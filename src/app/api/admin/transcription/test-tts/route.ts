import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import {
  getElevenLabsApiKeys,
  getFishApiKeys,
  getGeminiApiKeys,
  getTranscriptionConfig,
} from '@/lib/transcriptionConfig';
import {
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
  synthesizeWithElevenLabs,
  synthesizeWithFishAudio,
} from '@/lib/backupTts';
import { recordAiRequest } from '@/lib/ai/telemetry';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const TEST_PHRASE = 'Hello! Folio voice test succeeded.';
const TEST_TIMEOUT_MS = 35_000;

const testTtsSchema = z.object({
  provider: z.enum(['gemini', 'fish', 'elevenlabs']),
  apiKey: z.string().max(4000).optional(),
  apiKeys: z.array(z.string().max(4000)).max(20).optional(),
  model: z.string().trim().max(100).optional(),
  voice: z.string().trim().max(100).optional(),
  referenceId: z.string().trim().max(128).optional(),
});

function dedupeKeys(primary: string | undefined, backups: string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of [primary, ...(backups || [])]) {
    const k = (raw || '').trim();
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/**
 * POST /api/admin/transcription/test-tts
 * Runs a short live TTS synthesis against the chosen provider (Gemini, Fish Audio,
 * or ElevenLabs) using typed draft settings or stored encrypted keys, and returns
 * playable audio bytes + latency/model headers so admins can verify keys and models
 * (such as Fish Audio `s3-pro-free`) in one click.
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    const body = await readJson(req, testTtsSchema, 64_000);
    const stored = await getTranscriptionConfig();
    const typed = dedupeKeys(body.apiKey, body.apiKeys);
    const startedAt = Date.now();

    if (body.provider === 'gemini') {
      const keys = typed.length > 0 ? typed : getGeminiApiKeys(stored);
      if (keys.length === 0) {
        return NextResponse.json(
          { ok: false, error: 'Enter or save a Gemini API key first.' },
          { status: 400 }
        );
      }
      const model = normalizeGeminiTtsModel(body.model || stored.geminiTtsModel);
      const voice = normalizeGeminiVoice(body.voice || stored.geminiVoice);
      const payload = buildGeminiTtsRequest(TEST_PHRASE, voice);

      let lastStatus = 0;
      let lastMessage = '';
      for (let i = 0; i < keys.length; i++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
        try {
          const res = await fetch(
            `${GEMINI_TTS_BASE_URL}/${encodeURIComponent(model)}:generateContent`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-goog-api-key': keys[i],
              },
              body: JSON.stringify(payload),
              signal: controller.signal,
            }
          );
          const raw = (await res.json().catch(() => null)) as
            | { error?: { message?: string } }
            | null;
          if (res.ok) {
            const audio = parseGeminiTtsResponse(raw);
            const latencyMs = Date.now() - startedAt;
            if (!audio) {
              recordAiRequest({
                userId: admin.id,
                feature: 'tts',
                modelId: model,
                provider: 'gemini-tts',
                outcome: 'empty',
                httpStatus: res.status,
                latencyMs,
                errorSummary: 'Gemini returned empty audio on admin test.',
              });
              return NextResponse.json(
                { ok: false, error: `Gemini (${model}) returned empty audio.`, latencyMs },
                { status: 400 }
              );
            }
            recordAiRequest({
              userId: admin.id,
              feature: 'tts',
              modelId: model,
              provider: 'gemini-tts',
              outcome: 'ok',
              httpStatus: res.status,
              latencyMs,
            });
            return new NextResponse(new Uint8Array(audio.audio), {
              status: 200,
              headers: {
                'content-type': audio.mimeType,
                'content-length': String(audio.audio.length),
                'cache-control': 'no-store',
                'x-folio-tts-provider': 'gemini',
                'x-folio-tts-model': model,
                'x-folio-tts-latency-ms': String(latencyMs),
                'x-folio-tts-key-index': `${i + 1}/${keys.length}`,
              },
            });
          }
          const msg = (raw?.error?.message || '').slice(0, 240);
          lastStatus = res.status;
          lastMessage = msg || `HTTP ${res.status}`;
          if (isGeminiTtsFailoverError(res.status, msg) && i < keys.length - 1) continue;
          break;
        } catch (err) {
          lastStatus = err instanceof Error && err.name === 'AbortError' ? 504 : 502;
          lastMessage =
            lastStatus === 504
              ? 'Request timed out.'
              : err instanceof Error
              ? err.message
              : 'Network error.';
          if (i < keys.length - 1) continue;
        } finally {
          clearTimeout(timer);
        }
      }

      const latencyMs = Date.now() - startedAt;
      recordAiRequest({
        userId: admin.id,
        feature: 'tts',
        modelId: model,
        provider: 'gemini-tts',
        outcome: lastStatus === 504 ? 'timeout' : 'error',
        httpStatus: lastStatus || null,
        latencyMs,
        errorSummary: lastMessage,
      });
      return NextResponse.json(
        {
          ok: false,
          status: lastStatus || 502,
          latencyMs,
          error: `Gemini (${model}) failed${lastStatus ? ` (HTTP ${lastStatus})` : ''}: ${lastMessage}`,
        },
        { status: 400 }
      );
    }

    if (body.provider === 'fish') {
      const keys = typed.length > 0 ? typed : getFishApiKeys(stored);
      if (keys.length === 0) {
        return NextResponse.json(
          { ok: false, error: 'Enter or save a Fish Audio API key first.' },
          { status: 400 }
        );
      }
      const model = normalizeFishTtsModel(body.model || stored.fishModel);
      const referenceId =
        body.referenceId !== undefined
          ? normalizeFishReferenceId(body.referenceId)
          : normalizeFishReferenceId(stored.fishReferenceId);

      let lastErr: { status: number; message: string; timeout?: boolean; empty?: boolean } | null = null;
      for (let i = 0; i < keys.length; i++) {
        const res = await synthesizeWithFishAudio({
          apiKey: keys[i],
          text: TEST_PHRASE,
          model,
          referenceId,
          timeoutMs: TEST_TIMEOUT_MS,
        });
        const latencyMs = Date.now() - startedAt;
        if (res.ok) {
          recordAiRequest({
            userId: admin.id,
            feature: 'tts',
            modelId: `fish:${model}`,
            provider: 'fish-audio',
            outcome: 'ok',
            httpStatus: res.status,
            latencyMs,
          });
          return new NextResponse(new Uint8Array(res.audio), {
            status: 200,
            headers: {
              'content-type': res.mimeType,
              'content-length': String(res.audio.length),
              'cache-control': 'no-store',
              'x-folio-tts-provider': 'fish-audio',
              'x-folio-tts-model': model,
              'x-folio-tts-latency-ms': String(latencyMs),
              'x-folio-tts-key-index': `${i + 1}/${keys.length}`,
            },
          });
        }
        lastErr = res;
      }

      const latencyMs = Date.now() - startedAt;
      recordAiRequest({
        userId: admin.id,
        feature: 'tts',
        modelId: `fish:${model}`,
        provider: 'fish-audio',
        outcome: lastErr?.empty ? 'empty' : lastErr?.timeout ? 'timeout' : 'error',
        httpStatus: lastErr?.status || null,
        latencyMs,
        errorSummary: lastErr?.message || 'Fish Audio test failed.',
      });
      return NextResponse.json(
        {
          ok: false,
          status: lastErr?.status || 502,
          latencyMs,
          error: `Fish Audio (${model}) failed${lastErr?.status ? ` (HTTP ${lastErr.status})` : ''}: ${lastErr?.message || 'Unknown error'}`,
        },
        { status: 400 }
      );
    }

    // ElevenLabs
    const keys = typed.length > 0 ? typed : getElevenLabsApiKeys(stored);
    if (keys.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Enter or save an ElevenLabs API key first.' },
        { status: 400 }
      );
    }
    const modelId = normalizeElevenLabsModel(body.model || stored.elevenlabsModelId);
    const voiceId = normalizeElevenLabsVoiceId(body.voice || stored.elevenlabsVoiceId);

    let lastErr: { status: number; message: string; timeout?: boolean; empty?: boolean } | null = null;
    for (let i = 0; i < keys.length; i++) {
      const res = await synthesizeWithElevenLabs({
        apiKey: keys[i],
        text: TEST_PHRASE,
        voiceId,
        modelId,
        timeoutMs: TEST_TIMEOUT_MS,
      });
      const latencyMs = Date.now() - startedAt;
      if (res.ok) {
        recordAiRequest({
          userId: admin.id,
          feature: 'tts',
          modelId: `elevenlabs:${modelId}`,
          provider: 'elevenlabs',
          outcome: 'ok',
          httpStatus: res.status,
          latencyMs,
        });
        return new NextResponse(new Uint8Array(res.audio), {
          status: 200,
          headers: {
            'content-type': res.mimeType,
            'content-length': String(res.audio.length),
            'cache-control': 'no-store',
            'x-folio-tts-provider': 'elevenlabs',
            'x-folio-tts-model': modelId,
            'x-folio-tts-latency-ms': String(latencyMs),
            'x-folio-tts-key-index': `${i + 1}/${keys.length}`,
          },
        });
      }
      lastErr = res;
    }

    const latencyMs = Date.now() - startedAt;
    recordAiRequest({
      userId: admin.id,
      feature: 'tts',
      modelId: `elevenlabs:${modelId}`,
      provider: 'elevenlabs',
      outcome: lastErr?.empty ? 'empty' : lastErr?.timeout ? 'timeout' : 'error',
      httpStatus: lastErr?.status || null,
      latencyMs,
      errorSummary: lastErr?.message || 'ElevenLabs test failed.',
    });
    return NextResponse.json(
      {
        ok: false,
        status: lastErr?.status || 502,
        latencyMs,
        error: `ElevenLabs (${modelId}) failed${lastErr?.status ? ` (HTTP ${lastErr.status})` : ''}: ${lastErr?.message || 'Unknown error'}`,
      },
      { status: 400 }
    );
  } catch (err) {
    return apiError(err);
  }
}
