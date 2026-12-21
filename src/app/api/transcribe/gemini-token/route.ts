import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, HttpError, ValidationError } from '@/lib/api';
import { enforceRateLimit } from '@/lib/rateLimit';
import { getTranscriptionConfig } from '@/lib/transcriptionConfig';
import { buildEphemeralTokenBody, GEMINI_AUTH_TOKENS_URL } from '@/lib/geminiLive';

export const dynamic = 'force-dynamic';

const TOKEN_TIMEOUT_MS = 10_000;

/**
 * Mint a short-lived Gemini Live ephemeral token so the browser can open a
 * WebSocket without ever seeing the admin's long-lived Gemini API key.
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    await requireUser();
    enforceRateLimit(req, 'transcribe:gemini-token', { max: 30, windowMs: 5 * 60_000 });

    const cfg = await getTranscriptionConfig();
    if (!cfg.geminiApiKey) {
      throw new ValidationError('Gemini Live transcription is not configured. Ask an admin to add a Gemini API key in the Admin Console.');
    }

    const now = Date.now();
    const body = buildEphemeralTokenBody({
      uses: 1,
      expireTime: new Date(now + 30 * 60_000).toISOString(),
      newSessionExpireTime: new Date(now + 60_000).toISOString(),
      model: cfg.geminiModel,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);
    try {
      const res = await fetch(GEMINI_AUTH_TOKENS_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': cfg.geminiApiKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => null)) as
        | { name?: string; error?: { message?: string } }
        | null;
      if (!res.ok || !data?.name) {
        const upstreamMsg = data?.error?.message || '';
        console.error(
          '[api/transcribe/gemini-token] token mint failed:',
          res.status,
          upstreamMsg || 'unknown error'
        );
        if (
          res.status === 401 ||
          res.status === 403 ||
          (res.status === 400 && /api key/i.test(upstreamMsg))
        ) {
          throw new HttpError(502, 'Gemini rejected the configured API key. Check the key in the Admin Console.');
        }
        if (res.status === 404) {
          throw new HttpError(502, 'The configured Gemini transcription model is not available for this API key.');
        }
        throw new HttpError(502, 'Could not start Gemini Live transcription. Try again shortly.');
      }

      return NextResponse.json({
        token: data.name,
        model: cfg.geminiModel,
        vocabulary: cfg.vocabulary,
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new HttpError(504, 'Gemini Live token request timed out.');
      }
      console.error('[api/transcribe/gemini-token] network error:', err instanceof Error ? err.message : err);
      throw new HttpError(502, 'Could not reach the Gemini Live service.');
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return apiError(err);
  }
}
