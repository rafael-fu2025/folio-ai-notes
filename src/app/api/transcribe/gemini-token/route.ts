import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, HttpError, ValidationError } from '@/lib/api';
import { enforceRateLimit } from '@/lib/rateLimit';
import { getGeminiApiKeys, getTranscriptionConfig } from '@/lib/transcriptionConfig';
import {
  buildEphemeralTokenBody,
  GEMINI_AUTH_TOKENS_URL,
  isGeminiAuthFailoverError,
} from '@/lib/geminiLive';

export const dynamic = 'force-dynamic';

const TOKEN_TIMEOUT_MS = 10_000;

type MintResult =
  | { ok: true; token: string }
  | { ok: false; kind: 'timeout' }
  | { ok: false; kind: 'network'; message: string }
  | { ok: false; kind: 'http'; status: number; upstreamMsg: string };

async function mintEphemeralToken(
  apiKey: string,
  body: Record<string, unknown>
): Promise<MintResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);
  try {
    const res = await fetch(GEMINI_AUTH_TOKENS_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => null)) as
      | { name?: string; error?: { message?: string } }
      | null;
    if (res.ok && data?.name) {
      return { ok: true, token: data.name };
    }
    return {
      ok: false,
      kind: 'http',
      status: res.status,
      upstreamMsg: data?.error?.message || '',
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, kind: 'timeout' };
    }
    return {
      ok: false,
      kind: 'network',
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mint a short-lived Gemini Live ephemeral token so the browser can open a
 * WebSocket without ever seeing the admin's long-lived Gemini API key.
 * Configured keys are tried in order (primary first, then backups) until one
 * succeeds or a non-retryable error occurs.
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    await requireUser();
    enforceRateLimit(req, 'transcribe:gemini-token', { max: 30, windowMs: 5 * 60_000 });

    const cfg = await getTranscriptionConfig();
    const keys = getGeminiApiKeys(cfg);
    if (keys.length === 0) {
      throw new ValidationError('Gemini Live transcription is not configured. Ask an admin to add a Gemini API key in the Admin Console.');
    }

    const now = Date.now();
    const body = buildEphemeralTokenBody({
      uses: 1,
      expireTime: new Date(now + 30 * 60_000).toISOString(),
      newSessionExpireTime: new Date(now + 60_000).toISOString(),
      model: cfg.geminiModel,
    });

    for (let i = 0; i < keys.length; i++) {
      const result = await mintEphemeralToken(keys[i], body);
      if (result.ok) {
        return NextResponse.json({
          token: result.token,
          model: cfg.geminiModel,
          vocabulary: cfg.vocabulary,
        });
      }

      const hasMoreKeys = i < keys.length - 1;

      if (result.kind === 'timeout') {
        console.error(`[api/transcribe/gemini-token] key attempt ${i + 1}/${keys.length} timed out`);
        if (hasMoreKeys) continue;
        throw new HttpError(504, 'Gemini Live token request timed out.');
      }

      if (result.kind === 'network') {
        console.error('[api/transcribe/gemini-token] network error:', result.message);
        throw new HttpError(502, 'Could not reach the Gemini Live service.');
      }

      const { status, upstreamMsg } = result;
      console.error(
        `[api/transcribe/gemini-token] key attempt ${i + 1}/${keys.length} failed: HTTP ${status} ${upstreamMsg.slice(0, 200)}`
      );

      const failover = isGeminiAuthFailoverError(status, upstreamMsg);
      if (failover && hasMoreKeys) continue;

      if (status === 404) {
        throw new HttpError(502, 'The configured Gemini transcription model is not available for this API key.');
      }
      if (
        status === 401 ||
        status === 403 ||
        status === 429 ||
        status >= 500 ||
        (status === 400 && /api key/i.test(upstreamMsg))
      ) {
        throw new HttpError(
          502,
          keys.length > 1
            ? `All ${keys.length} configured Gemini API keys failed. Check them in the Admin Console.`
            : 'Gemini rejected the configured API key. Check the keys in the Admin Console.'
        );
      }
      if (failover) {
        throw new HttpError(
          502,
          keys.length > 1
            ? `All ${keys.length} configured Gemini API keys failed. Check them in the Admin Console.`
            : 'Gemini rejected the configured API key. Check the keys in the Admin Console.'
        );
      }
      throw new HttpError(502, 'Could not start Gemini Live transcription. Try again shortly.');
    }

    throw new HttpError(502, 'Could not start Gemini Live transcription. Try again shortly.');
  } catch (err) {
    return apiError(err);
  }
}
