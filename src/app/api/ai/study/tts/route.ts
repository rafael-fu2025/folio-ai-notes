import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, HttpError, readJson } from '@/lib/api';
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getGeminiApiKeys, getTranscriptionConfig } from '@/lib/transcriptionConfig';
import {
  DEFAULT_GEMINI_TTS_MODEL,
  GEMINI_TTS_BASE_URL,
  buildGeminiTtsRequest,
  isGeminiTtsFailoverError,
  normalizeGeminiTtsModel,
  normalizeGeminiVoice,
  parseGeminiTtsResponse,
} from '@/lib/geminiTts';
import { aiStudyTtsSchema } from '@/lib/validation';
import { requireServiceUser } from '@/lib/serviceGuards';
import { recordAiRequest } from '@/lib/ai/telemetry';

export const dynamic = 'force-dynamic';

const TTS_TIMEOUT_MS = 60_000;
const TTS_RATE_LIMIT = { max: 30, windowMs: 60_000 };

interface GeminiErrorBody {
  error?: { message?: string; status?: string };
}

/**
 * Generate spoken audio for a Study Mode overview with Gemini TTS using the
 * Gemini API keys configured for live transcription. Returns audio bytes
 * (WAV/MP3) so the browser can play them with a normal <audio> element.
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
    const keys = getGeminiApiKeys(cfg);
    if (keys.length === 0) {
      throw new HttpError(
        503,
        'Gemini voice is not configured. Ask an admin to add a Gemini API key in the Admin Console.'
      );
    }

    const voice = body.voice ? normalizeGeminiVoice(body.voice) : normalizeGeminiVoice(cfg.geminiVoice);
    const configuredModel = normalizeGeminiTtsModel(cfg.geminiTtsModel);
    // Try the admin-configured model first, then the built-in default as a
    // fallback in case the configured model name is not available to this key.
    const models = Array.from(new Set([configuredModel, DEFAULT_GEMINI_TTS_MODEL]));
    const payload = buildGeminiTtsRequest(text, voice);

    let lastStatus = 0;
    let lastMessage = '';
    let lastModel = configuredModel;
    const startedAt = Date.now();
    let telemetryRecorded = false;
    const recordTtsTelemetry = (
      outcome: 'ok' | 'empty' | 'error' | 'timeout',
      modelId: string,
      httpStatus: number | null,
      errorSummary?: string
    ) => {
      if (telemetryRecorded) return;
      telemetryRecorded = true;
      recordAiRequest({
        userId: user.id,
        feature: 'tts',
        modelId,
        provider: 'gemini-tts',
        outcome,
        httpStatus,
        latencyMs: Date.now() - startedAt,
        errorSummary: errorSummary || '',
      });
    };

    for (const model of models) {
      lastModel = model;
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const hasMoreKeys = i < keys.length - 1;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TTS_TIMEOUT_MS);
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
              recordTtsTelemetry('empty', model, res.status, 'Gemini returned no audio for this overview.');
              throw new HttpError(502, 'Gemini returned no audio for this overview.');
            }
            recordTtsTelemetry('ok', model, res.status);
            if (body.noteId) {
              try {
                await ensureDatabaseReady();
                await getPool().query(
                  `INSERT INTO note_audio_overviews
                     (note_id, user_id, script, audio, mime_type, voice, tts_source, generated_at)
                   VALUES ($1, $2, $3, $4, $5, $6, 'gemini', now())
                   ON CONFLICT (note_id) DO UPDATE SET
                     user_id = EXCLUDED.user_id,
                     script = EXCLUDED.script,
                     audio = EXCLUDED.audio,
                     mime_type = EXCLUDED.mime_type,
                     voice = EXCLUDED.voice,
                     tts_source = 'gemini',
                     generated_at = now()`,
                  [body.noteId, user.id, text, audio.audio, audio.mimeType, voice]
                );
              } catch (err) {
                console.error(
                  '[api/ai/study/tts] failed to persist audio overview:',
                  err instanceof Error ? err.message : err
                );
              }
            }
            return new NextResponse(new Uint8Array(audio.audio), {
              status: 200,
              headers: {
                'content-type': audio.mimeType,
                'content-length': String(audio.audio.length),
                'cache-control': 'no-store',
                'x-folio-voice': voice,
              },
            });
          }

          const upstreamMessage =
            ((raw as GeminiErrorBody | null)?.error?.message || '').slice(0, 300);
          lastStatus = res.status;
          lastMessage = upstreamMessage;
          console.error(
            `[api/ai/study/tts] model ${model} key ${i + 1}/${keys.length} failed: HTTP ${res.status} ${upstreamMessage.slice(0, 160)}`
          );

          if (isGeminiTtsFailoverError(res.status, upstreamMessage) && hasMoreKeys) {
            continue;
          }
          // Try the next model for model-specific failures; otherwise stop.
          if (isGeminiTtsFailoverError(res.status, upstreamMessage)) {
            break;
          }
          recordTtsTelemetry('error', model, res.status, upstreamMessage || `HTTP ${res.status}`);
          throw new HttpError(502, 'Could not generate voice audio with Gemini.');
        } catch (err) {
          if (err instanceof HttpError) throw err;
          if (err instanceof Error && err.name === 'AbortError') {
            lastStatus = 504;
            lastMessage = 'timeout';
            if (hasMoreKeys) continue;
            break;
          }
          console.error(
            '[api/ai/study/tts] network error:',
            err instanceof Error ? err.message : 'unknown'
          );
          lastStatus = 502;
          lastMessage = 'network';
          if (hasMoreKeys) continue;
          break;
        } finally {
          clearTimeout(timer);
        }
      }
    }

    recordTtsTelemetry(
      lastStatus === 504 ? 'timeout' : 'error',
      lastModel,
      lastStatus || null,
      lastMessage === 'timeout'
        ? 'Gemini voice request timed out.'
        : lastMessage === 'network'
        ? 'Could not reach the Gemini voice service.'
        : lastMessage || (lastStatus ? `Gemini TTS failed (HTTP ${lastStatus}).` : 'Gemini TTS failed.')
    );

    if (lastStatus === 429) {
      throw new HttpError(429, 'Gemini voice rate limit reached. Try again shortly.');
    }
    if (lastStatus === 401 || lastStatus === 403) {
      throw new HttpError(
        403,
        keys.length > 1
          ? `All ${keys.length} configured Gemini API keys failed. Check them in the Admin Console.`
          : 'Gemini rejected the configured API key. Check the keys in the Admin Console.'
      );
    }
    if (lastStatus === 404 || (lastStatus === 400 && /model/i.test(lastMessage))) {
      throw new HttpError(
        502,
        'The configured Gemini voice model is not available for this API key. Check the TTS model in the Admin Console.'
      );
    }
    if (lastStatus === 504) {
      throw new HttpError(504, 'Gemini voice request timed out. Try again.');
    }
    if (lastStatus === 502 && lastMessage === 'network') {
      throw new HttpError(502, 'Could not reach the Gemini voice service.');
    }
    throw new HttpError(
      502,
      'Could not generate voice audio. Check the Gemini TTS model and API key in the Admin Console.'
    );
  } catch (err) {
    return apiError(err);
  }
}
