import { NextResponse } from 'next/server';
import { apiError, assertSameOrigin, HttpError, readJson } from '@/lib/api';
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import {
  getElevenLabsApiKeys,
  getFishApiKeys,
  getGeminiApiKeys,
  getTranscriptionConfig,
} from '@/lib/transcriptionConfig';
import {
  DEFAULT_GEMINI_TTS_MODEL,
  GEMINI_TTS_BASE_URL,
  buildGeminiTtsRequest,
  isGeminiTtsFailoverError,
  normalizeGeminiTtsModel,
  normalizeGeminiVoice,
  parseGeminiTtsResponse,
} from '@/lib/geminiTts';
import {
  normalizeElevenLabsModel,
  normalizeElevenLabsVoiceId,
  normalizeFishReferenceId,
  normalizeFishTtsModel,
  normalizeTtsProviderOrder,
  synthesizeWithElevenLabs,
  synthesizeWithFishAudio,
  type TtsProviderId,
} from '@/lib/backupTts';
import { aiStudyTtsSchema } from '@/lib/validation';
import { requireServiceUser } from '@/lib/serviceGuards';
import { recordAiRequest } from '@/lib/ai/telemetry';
import {
  orderCandidateKeys,
  recordKeyFailure,
  recordKeySuccess,
} from '@/lib/keyRotation';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const TTS_RATE_LIMIT = { max: 60, windowMs: 60_000 };

interface GeminiErrorBody {
  error?: { message?: string; status?: string };
}

async function persistAudioOverview(opts: {
  noteId?: string;
  userId: string;
  text: string;
  audio: Buffer;
  mimeType: string;
  voice: string;
  ttsSource: 'gemini' | 'fish' | 'elevenlabs';
}) {
  if (!opts.noteId) return;
  try {
    await ensureDatabaseReady();
    await getPool().query(
      `INSERT INTO note_audio_overviews
         (note_id, user_id, script, audio, mime_type, voice, tts_source, generated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (note_id) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         script = EXCLUDED.script,
         audio = EXCLUDED.audio,
         mime_type = EXCLUDED.mime_type,
         voice = EXCLUDED.voice,
         tts_source = EXCLUDED.tts_source,
         generated_at = now()`,
      [opts.noteId, opts.userId, opts.text, opts.audio, opts.mimeType, opts.voice, opts.ttsSource]
    );
  } catch (err) {
    console.error(
      '[api/ai/study/tts] failed to persist audio overview:',
      err instanceof Error ? err.message : err
    );
  }
}

const PROVIDER_LABELS: Record<TtsProviderId, string> = {
  gemini: 'Gemini',
  fish: 'Fish Audio',
  elevenlabs: 'ElevenLabs',
};

/**
 * Return the configured TTS providers in the admin's active priority order.
 * Used by Study Mode to run each provider in its own fresh serverless budget
 * in the exact order configured by the admin (zero secrets exposed).
 */
export async function GET() {
  try {
    await requireServiceUser('study');
    const cfg = await getTranscriptionConfig();
    const allOrder = normalizeTtsProviderOrder(cfg.ttsProviderOrder);
    const hasProvider: Record<TtsProviderId, boolean> = {
      gemini: getGeminiApiKeys(cfg).length > 0,
      fish: getFishApiKeys(cfg).length > 0,
      elevenlabs: getElevenLabsApiKeys(cfg).length > 0,
    };
    const order = allOrder.filter((p) => hasProvider[p]);
    return NextResponse.json(
      { order, allOrder },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return apiError(err);
  }
}

/**
 * Generate spoken audio for a Study Mode overview.
 * Auto-failover follows the admin-configured provider priority order
 * (default: Gemini → Fish Audio → ElevenLabs), rotating keys within each
 * provider before moving to the next.
 * Returns audio bytes (WAV/MP3) so the browser can play them with a normal <audio> element.
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('study');
    await enforceUserAndIpRateLimitAsync(req, user.id, 'ai-study-tts', TTS_RATE_LIMIT);

    const body = await readJson(req, aiStudyTtsSchema, 64_000);
    const text = body.text.trim();
    if (!text) {
      throw new HttpError(400, 'Text is required.');
    }

    if (body.noteId) {
      await ensureDatabaseReady();
      const owned = await getPool().query<{ is_private: boolean }>(
        `SELECT is_private FROM notes WHERE id = $1 AND user_id = $2`,
        [body.noteId, user.id]
      );
      if (!owned.rows[0]) {
        throw new HttpError(404, 'Note not found.');
      }
      if (owned.rows[0].is_private) {
        throw new HttpError(403, 'This note is privacy-locked and cannot be used with AI.');
      }
    }

    const cfg = await getTranscriptionConfig();
    const keys = orderCandidateKeys('gemini', getGeminiApiKeys(cfg), cfg.geminiKeyStrategy);
    const fishKeys = orderCandidateKeys('fish', getFishApiKeys(cfg), cfg.fishKeyStrategy);
    const elevenlabsKeys = orderCandidateKeys(
      'elevenlabs',
      getElevenLabsApiKeys(cfg),
      cfg.elevenlabsKeyStrategy
    );
    const requestedProvider = body.provider || 'auto';
    const configuredOrder = normalizeTtsProviderOrder(cfg.ttsProviderOrder);
    const hasProvider: Record<TtsProviderId, boolean> = {
      gemini: keys.length > 0,
      fish: fishKeys.length > 0,
      elevenlabs: elevenlabsKeys.length > 0,
    };

    if (requestedProvider === 'gemini' && !hasProvider.gemini) {
      return NextResponse.json(
        { skipped: true, error: 'Gemini TTS is not configured.' },
        { status: 503 }
      );
    }
    if (requestedProvider === 'fish' && !hasProvider.fish) {
      return NextResponse.json(
        { skipped: true, error: 'Fish Audio TTS is not configured.' },
        { status: 503 }
      );
    }
    if (requestedProvider === 'elevenlabs' && !hasProvider.elevenlabs) {
      return NextResponse.json(
        { skipped: true, error: 'ElevenLabs TTS is not configured.' },
        { status: 503 }
      );
    }

    if (!hasProvider.gemini && !hasProvider.fish && !hasProvider.elevenlabs) {
      throw new HttpError(
        503,
        'No voice provider is configured. Ask an admin to add a Gemini, Fish Audio, or ElevenLabs API key in Admin Console → Transcription.'
      );
    }

    const providersToTry: TtsProviderId[] =
      requestedProvider === 'auto' ? configuredOrder : [requestedProvider];

    const hasBackupAfter = (provider: TtsProviderId): boolean => {
      const idx = configuredOrder.indexOf(provider);
      if (idx < 0) return false;
      return configuredOrder.slice(idx + 1).some((next) => hasProvider[next]);
    };

    const geminiHasBackupAfter = hasBackupAfter('gemini');
    const geminiAttemptTimeoutMs =
      requestedProvider === 'gemini'
        ? geminiHasBackupAfter
          ? 25_000
          : 50_000
        : geminiHasBackupAfter
        ? 18_000
        : 50_000;
    const fishAttemptTimeoutMs = requestedProvider === 'fish' ? 52_000 : 25_000;
    const elevenAttemptTimeoutMs = requestedProvider === 'elevenlabs' ? 52_000 : 25_000;

    const voice = body.voice ? normalizeGeminiVoice(body.voice) : normalizeGeminiVoice(cfg.geminiVoice);
    const configuredModel = normalizeGeminiTtsModel(cfg.geminiTtsModel);
    // Try the admin-configured model first, then the built-in default as a
    // fallback in case the configured model name is not available to this key.
    const models = Array.from(new Set([configuredModel, DEFAULT_GEMINI_TTS_MODEL]));

    let lastStatus = 0;
    let lastMessage = '';
    let lastProvider: TtsProviderId = providersToTry[0] || 'gemini';

    for (const activeProvider of providersToTry) {
      if (activeProvider === 'gemini' && keys.length > 0) {
        const payload = buildGeminiTtsRequest(text, voice);
        const geminiStartedAt = Date.now();
        let geminiModelTried = configuredModel;
        let geminiStatus = 0;
        let geminiMessage = '';
        let geminiEmpty = false;

        outerGemini: for (const model of models) {
          geminiModelTried = model;
          for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const hasMoreKeys = i < keys.length - 1;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), geminiAttemptTimeoutMs);
            try {
              const res = await fetch(
                `${GEMINI_TTS_BASE_URL}/${encodeURIComponent(model)}:generateContent`,
                {
                  method: 'POST',
                  headers: {
                    'content-type': 'application/json',
                    'x-goog-api-key': key,
                  },
                  body: JSON.stringify(payload),
                  signal: controller.signal,
                }
              );
              const raw = (await res.json().catch(() => null)) as unknown;

              if (res.ok) {
                const audio = parseGeminiTtsResponse(raw);
                if (!audio) {
                  geminiStatus = res.status;
                  geminiMessage = 'Gemini returned no audio for this overview.';
                  geminiEmpty = true;
                  break outerGemini;
                }
                recordKeySuccess('gemini', key);
                recordAiRequest({
                  userId: user.id,
                  feature: 'tts',
                  modelId: model,
                  provider: 'gemini-tts',
                  outcome: 'ok',
                  httpStatus: res.status,
                  latencyMs: Date.now() - geminiStartedAt,
                });
                await persistAudioOverview({
                  noteId: body.noteId,
                  userId: user.id,
                  text,
                  audio: audio.audio,
                  mimeType: audio.mimeType,
                  voice,
                  ttsSource: 'gemini',
                });
                return new NextResponse(new Uint8Array(audio.audio), {
                  status: 200,
                  headers: {
                    'content-type': audio.mimeType,
                    'content-length': String(audio.audio.length),
                    'cache-control': 'no-store',
                    'x-folio-voice': voice,
                    'x-folio-tts-provider': 'gemini',
                  },
                });
              }

              const upstreamMessage =
                ((raw as GeminiErrorBody | null)?.error?.message || '').slice(0, 300);
              geminiStatus = res.status;
              geminiMessage = upstreamMessage;
              console.error(
                `[api/ai/study/tts] gemini model ${model} key ${i + 1}/${keys.length} failed: HTTP ${res.status} ${upstreamMessage.slice(0, 160)}`
              );

              if (isGeminiTtsFailoverError(res.status, upstreamMessage)) {
                recordKeyFailure('gemini', key, {
                  exhausted: res.status === 402 || /quota|credit|billing/i.test(upstreamMessage),
                });
                if (hasMoreKeys) continue;
                break;
              }
              break outerGemini;
            } catch (err) {
              if (err instanceof Error && err.name === 'AbortError') {
                geminiStatus = 504;
                geminiMessage = 'timeout';
                if (hasMoreKeys) continue;
                break;
              }
              console.error(
                '[api/ai/study/tts] gemini network error:',
                err instanceof Error ? err.message : 'unknown'
              );
              geminiStatus = 502;
              geminiMessage = 'network';
              if (hasMoreKeys) continue;
              break;
            } finally {
              clearTimeout(timer);
            }
          }
        }

        lastStatus = geminiStatus;
        lastMessage = geminiMessage;
        lastProvider = 'gemini';
        recordAiRequest({
          userId: user.id,
          feature: 'tts',
          modelId: geminiModelTried,
          provider: 'gemini-tts',
          outcome: geminiEmpty ? 'empty' : geminiStatus === 504 ? 'timeout' : 'error',
          httpStatus: geminiStatus || null,
          latencyMs: Date.now() - geminiStartedAt,
          errorSummary:
            geminiMessage === 'timeout'
              ? 'Gemini voice request timed out.'
              : geminiMessage === 'network'
              ? 'Could not reach the Gemini voice service.'
              : geminiMessage || (geminiStatus ? `Gemini TTS failed (HTTP ${geminiStatus}).` : 'Gemini TTS failed.'),
        });
      }

      if (activeProvider === 'fish' && fishKeys.length > 0) {
        const fishModel = normalizeFishTtsModel(cfg.fishModel);
        const fishRef = normalizeFishReferenceId(cfg.fishReferenceId);
        const fishStartedAt = Date.now();
        let lastFishErr: { status: number; message: string; timeout?: boolean; empty?: boolean } | null = null;

        for (let i = 0; i < fishKeys.length; i++) {
          const fishRes = await synthesizeWithFishAudio({
            apiKey: fishKeys[i],
            text,
            model: fishModel,
            referenceId: fishRef,
            timeoutMs: fishAttemptTimeoutMs,
          });

          if (fishRes.ok) {
            recordKeySuccess('fish', fishKeys[i]);
            recordAiRequest({
              userId: user.id,
              feature: 'tts',
              modelId: `fish:${fishModel}`,
              provider: 'fish-audio',
              outcome: 'ok',
              httpStatus: fishRes.status,
              latencyMs: Date.now() - fishStartedAt,
            });
            const voiceLabel = fishRef ? `Fish (${fishRef.slice(0, 12)})` : `Fish (${fishModel})`;
            await persistAudioOverview({
              noteId: body.noteId,
              userId: user.id,
              text,
              audio: fishRes.audio,
              mimeType: fishRes.mimeType,
              voice: voiceLabel,
              ttsSource: 'fish',
            });
            return new NextResponse(new Uint8Array(fishRes.audio), {
              status: 200,
              headers: {
                'content-type': fishRes.mimeType,
                'content-length': String(fishRes.audio.length),
                'cache-control': 'no-store',
                'x-folio-voice': voiceLabel,
                'x-folio-tts-provider': 'fish-audio',
              },
            });
          }

          console.error(
            `[api/ai/study/tts] fish-audio (${fishModel}) key ${i + 1}/${fishKeys.length} failed: HTTP ${fishRes.status} ${fishRes.message.slice(0, 160)}`
          );
          if (fishRes.status === 401 || fishRes.status === 402 || fishRes.status === 403 || fishRes.status === 429) {
            recordKeyFailure('fish', fishKeys[i], {
              exhausted: fishRes.status === 402 || /credit|balance|quota/i.test(fishRes.message),
            });
          }
          lastFishErr = fishRes;
        }

        if (lastFishErr) {
          lastStatus = lastFishErr.status;
          lastMessage = lastFishErr.message;
          lastProvider = 'fish';
          recordAiRequest({
            userId: user.id,
            feature: 'tts',
            modelId: `fish:${fishModel}`,
            provider: 'fish-audio',
            outcome: lastFishErr.empty ? 'empty' : lastFishErr.timeout ? 'timeout' : 'error',
            httpStatus: lastFishErr.status || null,
            latencyMs: Date.now() - fishStartedAt,
            errorSummary: lastFishErr.message,
          });
        }
      }

      if (activeProvider === 'elevenlabs' && elevenlabsKeys.length > 0) {
        const elevenModel = normalizeElevenLabsModel(cfg.elevenlabsModelId);
        const elevenVoice = normalizeElevenLabsVoiceId(cfg.elevenlabsVoiceId);
        const elevenStartedAt = Date.now();
        let lastElevenErr: { status: number; message: string; timeout?: boolean; empty?: boolean } | null = null;

        for (let i = 0; i < elevenlabsKeys.length; i++) {
          const elevenRes = await synthesizeWithElevenLabs({
            apiKey: elevenlabsKeys[i],
            text,
            voiceId: elevenVoice,
            modelId: elevenModel,
            timeoutMs: elevenAttemptTimeoutMs,
          });

          if (elevenRes.ok) {
            recordKeySuccess('elevenlabs', elevenlabsKeys[i]);
            recordAiRequest({
              userId: user.id,
              feature: 'tts',
              modelId: `elevenlabs:${elevenModel}`,
              provider: 'elevenlabs',
              outcome: 'ok',
              httpStatus: elevenRes.status,
              latencyMs: Date.now() - elevenStartedAt,
            });
            const voiceLabel = `ElevenLabs (${elevenVoice.slice(0, 12)})`;
            await persistAudioOverview({
              noteId: body.noteId,
              userId: user.id,
              text,
              audio: elevenRes.audio,
              mimeType: elevenRes.mimeType,
              voice: voiceLabel,
              ttsSource: 'elevenlabs',
            });
            return new NextResponse(new Uint8Array(elevenRes.audio), {
              status: 200,
              headers: {
                'content-type': elevenRes.mimeType,
                'content-length': String(elevenRes.audio.length),
                'cache-control': 'no-store',
                'x-folio-voice': voiceLabel,
                'x-folio-tts-provider': 'elevenlabs',
              },
            });
          }

          console.error(
            `[api/ai/study/tts] elevenlabs (${elevenModel}) key ${i + 1}/${elevenlabsKeys.length} failed: HTTP ${elevenRes.status} ${elevenRes.message.slice(0, 160)}`
          );
          if (
            elevenRes.status === 401 ||
            elevenRes.status === 402 ||
            elevenRes.status === 403 ||
            elevenRes.status === 429
          ) {
            recordKeyFailure('elevenlabs', elevenlabsKeys[i], {
              exhausted:
                elevenRes.status === 402 || /quota|credit|character/i.test(elevenRes.message),
            });
          }
          lastElevenErr = elevenRes;
        }

        if (lastElevenErr) {
          lastStatus = lastElevenErr.status;
          lastMessage = lastElevenErr.message;
          lastProvider = 'elevenlabs';
          recordAiRequest({
            userId: user.id,
            feature: 'tts',
            modelId: `elevenlabs:${elevenModel}`,
            provider: 'elevenlabs',
            outcome: lastElevenErr.empty ? 'empty' : lastElevenErr.timeout ? 'timeout' : 'error',
            httpStatus: lastElevenErr.status || null,
            latencyMs: Date.now() - elevenStartedAt,
            errorSummary: lastElevenErr.message,
          });
        }
      }
    }

    const activeConfigured = providersToTry.filter((p) => hasProvider[p]);
    if (activeConfigured.length > 1) {
      const labelList = activeConfigured.map((p) => PROVIDER_LABELS[p]).join(', ');
      throw new HttpError(
        lastStatus === 429 ? 429 : lastStatus === 504 ? 504 : 502,
        `All configured voice providers (${labelList}) failed. Check API keys and quotas in Admin Console → AI Monitoring.`
      );
    }

    if (lastStatus === 429) {
      throw new HttpError(429, 'Voice API rate limit reached. Try again shortly.');
    }
    if (lastStatus === 401 || lastStatus === 403) {
      throw new HttpError(
        403,
        lastProvider === 'gemini' && keys.length > 1
          ? `All ${keys.length} configured Gemini API keys failed. Check them in the Admin Console.`
          : 'The configured voice provider rejected the API key. Check the keys in Admin Console → Transcription.'
      );
    }
    if (lastStatus === 404 || (lastStatus === 400 && /model/i.test(lastMessage))) {
      throw new HttpError(
        502,
        'The configured voice model is not available for this API key. Check TTS settings in the Admin Console.'
      );
    }
    if (lastStatus === 504) {
      throw new HttpError(504, 'Voice generation request timed out. Try again.');
    }
    if (lastStatus === 502 && lastMessage === 'network') {
      throw new HttpError(502, 'Could not reach the voice service.');
    }
    throw new HttpError(
      502,
      'Could not generate voice audio. Check your TTS provider settings and API keys in the Admin Console.'
    );
  } catch (err) {
    return apiError(err);
  }
}
