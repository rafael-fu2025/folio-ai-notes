import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, HttpError, ValidationError } from '@/lib/api';
import { enforceUserAndIpRateLimitAsync } from '@/lib/rateLimit';
import { getGeminiApiKeys, getTranscriptionConfig } from '@/lib/transcriptionConfig';
import {
  buildEphemeralTokenBody,
  GEMINI_AUTH_TOKENS_URL,
  isGeminiAuthFailoverError,
} from '@/lib/geminiLive';
import { orderItemsWithAvoidHint } from '@/lib/geminiReconnect';
import { requireServiceUser } from '@/lib/serviceGuards';
import { recordAiRequest } from '@/lib/ai/telemetry';
import {
  orderCandidateKeys,
  recordKeyFailure,
  recordKeySuccess,
} from '@/lib/keyRotation';

export const dynamic = 'force-dynamic';

const TOKEN_TIMEOUT_MS = 10_000;
const KEY_COOLDOWN_MS = 60_000;

/** Short, non-secret identifier for a configured API key (never exposes the key). */
function getKeyId(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
}

// Short in-memory cooldown so a rate-limited/failing key isn't hammered first on every reconnect.
const keyCooldowns = new Map<string, number>();

function isKeyCooledDown(keyId: string, now: number): boolean {
  const until = keyCooldowns.get(keyId);
  if (!until) return false;
  if (now >= until) {
    keyCooldowns.delete(keyId);
    return false;
  }
  return true;
}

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
    const user = await requireServiceUser('transcription');
    await enforceUserAndIpRateLimitAsync(req, user.id, 'transcribe:gemini-token', {
      max: 30,
      windowMs: 5 * 60_000,
    });

    const cfg = await getTranscriptionConfig();
    const rawKeys = getGeminiApiKeys(cfg);
    if (rawKeys.length === 0) {
      throw new ValidationError('Gemini Live transcription is not configured. Ask an admin to add a Gemini API key in the Admin Console.');
    }
    const keys = orderCandidateKeys('gemini', rawKeys, cfg.geminiKeyStrategy);

    const reqBody = (await req.json().catch(() => ({}))) as { avoidKeyId?: unknown };
    const avoidKeyId =
      typeof reqBody.avoidKeyId === 'string' && reqBody.avoidKeyId.length <= 64
        ? reqBody.avoidKeyId.trim()
        : '';

    const keyEntries = keys.map((key) => ({ key, keyId: getKeyId(key) }));
    const rotated = orderItemsWithAvoidHint(keyEntries, avoidKeyId, (entry) => entry.keyId);
    const now = Date.now();
    // Prefer keys not in cooldown, falling back to cooled keys if all are cooling down.
    const orderedKeys = [
      ...rotated.filter((e) => !isKeyCooledDown(e.keyId, now)),
      ...rotated.filter((e) => isKeyCooledDown(e.keyId, now)),
    ];

    const body = buildEphemeralTokenBody({
      uses: 1,
      expireTime: new Date(now + 30 * 60_000).toISOString(),
      newSessionExpireTime: new Date(now + 60_000).toISOString(),
      model: cfg.geminiModel,
    });

    const startedAt = Date.now();
    const recordLiveTelemetry = (
      outcome: 'ok' | 'error' | 'timeout',
      httpStatus: number | null,
      errorSummary?: string
    ) => {
      recordAiRequest({
        userId: user.id,
        feature: 'transcription',
        modelId: cfg.geminiModel,
        provider: 'gemini-live',
        outcome,
        httpStatus,
        latencyMs: Date.now() - startedAt,
        errorSummary: errorSummary || '',
      });
    };

    for (let i = 0; i < orderedKeys.length; i++) {
      const { key, keyId } = orderedKeys[i];
      const result = await mintEphemeralToken(key, body);
      if (result.ok) {
        keyCooldowns.delete(keyId);
        recordKeySuccess('gemini', key);
        recordLiveTelemetry('ok', 200);
        return NextResponse.json({
          token: result.token,
          keyId,
          keyCount: keys.length,
          model: cfg.geminiModel,
          vocabulary: cfg.vocabulary,
        });
      }

      const hasMoreKeys = i < orderedKeys.length - 1;

      if (result.kind === 'timeout') {
        console.error(`[api/transcribe/gemini-token] key attempt ${i + 1}/${orderedKeys.length} timed out`);
        if (hasMoreKeys) continue;
        recordLiveTelemetry('timeout', 504, 'Gemini Live token request timed out.');
        throw new HttpError(504, 'Gemini Live token request timed out.');
      }

      if (result.kind === 'network') {
        console.error('[api/transcribe/gemini-token] network error:', result.message);
        recordLiveTelemetry('error', 502, 'Could not reach the Gemini Live service.');
        throw new HttpError(502, 'Could not reach the Gemini Live service.');
      }

      const { status, upstreamMsg } = result;
      console.error(
        `[api/transcribe/gemini-token] key attempt ${i + 1}/${orderedKeys.length} failed: HTTP ${status} ${upstreamMsg.slice(0, 200)}`
      );

      if (status === 429 || status === 401 || status === 403) {
        keyCooldowns.set(keyId, Date.now() + KEY_COOLDOWN_MS);
        recordKeyFailure('gemini', key, {
          exhausted: /quota|billing|credit/i.test(upstreamMsg),
        });
      }

      const failover = isGeminiAuthFailoverError(status, upstreamMsg);
      if (failover && hasMoreKeys) continue;

      recordLiveTelemetry('error', status, upstreamMsg || `Gemini Live failed (HTTP ${status}).`);

      if (status === 404) {
        throw new HttpError(502, 'The configured Gemini transcription model is not available for this API key.');
      }
      if (status === 429) {
        return NextResponse.json(
          {
            error:
              keys.length > 1
                ? `All ${keys.length} configured Gemini API keys are rate-limited. Retrying shortly.`
                : 'Gemini API rate limit reached. Retrying shortly.',
          },
          { status: 429, headers: { 'Retry-After': '10' } }
        );
      }
      if (status >= 500) {
        throw new HttpError(503, 'Gemini Live service is temporarily unavailable. Retrying shortly.');
      }
      if (
        status === 401 ||
        status === 403 ||
        (status === 400 && /api key/i.test(upstreamMsg))
      ) {
        throw new HttpError(
          403,
          keys.length > 1
            ? `All ${keys.length} configured Gemini API keys failed. Check them in the Admin Console.`
            : 'Gemini rejected the configured API key. Check the keys in the Admin Console.'
        );
      }
      if (failover) {
        throw new HttpError(
          403,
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
