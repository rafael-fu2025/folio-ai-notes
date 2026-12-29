import { HttpError } from './api';
import { getClientIp } from './clientIp';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_TIMEOUT_MS = 8_000;

export function getTurnstileSiteKey(): string {
  return (
    process.env.TURNSTILE_SITE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() ||
    ''
  );
}

export function getTurnstileSecretKey(): string {
  return process.env.TURNSTILE_SECRET_KEY?.trim() || '';
}

export function isTurnstileEnabled(): boolean {
  return Boolean(getTurnstileSiteKey() && getTurnstileSecretKey());
}

/**
 * Verify a Cloudflare Turnstile response token server-side.
 * No-ops gracefully when Turnstile env vars are not configured.
 */
export async function verifyTurnstileToken(
  req: Request,
  token: string | null | undefined,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true; skipped?: boolean }> {
  if (!isTurnstileEnabled()) {
    return { ok: true, skipped: true };
  }

  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken || cleanToken.length > 4096) {
    throw new HttpError(400, 'Please complete the bot verification check and try again.');
  }

  const secret = getTurnstileSecretKey();
  const remoteIp = getClientIp(req);
  const form = new URLSearchParams();
  form.set('secret', secret);
  form.set('response', cleanToken);
  if (remoteIp && remoteIp !== 'unknown') {
    form.set('remoteip', remoteIp);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TURNSTILE_TIMEOUT_MS);
  try {
    const res = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new HttpError(502, 'Bot verification service is temporarily unavailable. Try again.');
    }
    const data = (await res.json().catch(() => null)) as {
      success?: boolean;
      'error-codes'?: string[];
    } | null;
    if (!data?.success) {
      throw new HttpError(400, 'Bot verification failed or expired. Please try again.');
    }
    return { ok: true };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, 'Could not verify bot protection token. Please try again.');
  } finally {
    clearTimeout(timer);
  }
}
