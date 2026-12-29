import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from './crypto';
import { getAppOrigin } from './email/config';

export type OAuthProvider = 'google' | 'github';

export const OAUTH_STATE_COOKIE = 'folio_oauth_state';
export const OAUTH_MFA_COOKIE = 'folio_oauth_mfa';
const OAUTH_STATE_TTL_SECONDS = 600; // 10 minutes
const OAUTH_MFA_TTL_SECONDS = 300; // 5 minutes

export function parseOAuthProvider(raw: string | null | undefined): OAuthProvider | null {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'google' || clean === 'github') return clean;
  return null;
}

export function getOAuthCredentials(provider: OAuthProvider): {
  clientId: string;
  clientSecret: string;
} | null {
  if (provider === 'google') {
    const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }
  const clientId = (process.env.GITHUB_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GITHUB_CLIENT_SECRET || '').trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function isOAuthProviderConfigured(provider: OAuthProvider): boolean {
  return getOAuthCredentials(provider) !== null;
}

export function getOAuthCallbackUrl(req: Request, provider: OAuthProvider): string {
  const origin = getAppOrigin(req).replace(/\/+$/, '');
  return `${origin}/api/auth/oauth/${provider}/callback`;
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function generateOAuthState(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function oauthCookieOptions(maxAgeSeconds: number) {
  const secure =
    process.env.FOLIO_COOKIE_SECURE === 'true' ||
    (process.env.FOLIO_COOKIE_SECURE !== 'false' && process.env.NODE_ENV === 'production');
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}

export interface StoredOAuthState {
  provider: OAuthProvider;
  state: string;
  codeVerifier: string;
  exp: number;
}

export function sealOAuthState(payload: Omit<StoredOAuthState, 'exp'>): string {
  const record: StoredOAuthState = {
    ...payload,
    exp: Date.now() + OAUTH_STATE_TTL_SECONDS * 1000,
  };
  return encryptSecret(JSON.stringify(record));
}

export function unsealOAuthState(cookieValue: string | undefined): StoredOAuthState | null {
  if (!cookieValue) return null;
  try {
    const raw = decryptSecret(cookieValue);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredOAuthState>;
    if (
      (parsed.provider !== 'google' && parsed.provider !== 'github') ||
      typeof parsed.state !== 'string' ||
      typeof parsed.codeVerifier !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return parsed as StoredOAuthState;
  } catch {
    return null;
  }
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function sealOAuthMfaChallenge(userId: string): string {
  return encryptSecret(
    JSON.stringify({
      userId,
      exp: Date.now() + OAUTH_MFA_TTL_SECONDS * 1000,
    })
  );
}

export function unsealOAuthMfaChallenge(cookieValue: string | undefined): { userId: string } | null {
  if (!cookieValue) return null;
  try {
    const raw = decryptSecret(cookieValue);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId?: unknown; exp?: unknown };
    if (
      typeof parsed.userId !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return { userId: parsed.userId };
  } catch {
    return null;
  }
}

export function buildOAuthAuthorizeUrl(params: {
  provider: OAuthProvider;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  if (params.provider === 'google') {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', params.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('state', params.state);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('prompt', 'select_account');
    return url.toString();
  }
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('scope', 'read:user user:email');
  url.searchParams.set('state', params.state);
  return url.toString();
}

export interface VerifiedOAuthProfile {
  provider: OAuthProvider;
  providerUserId: string;
  email: string;
  name: string;
}

const OAUTH_FETCH_TIMEOUT_MS = 12_000;

async function fetchJsonWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OAUTH_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Exchange an authorization code for a verified provider profile.
 * Strictly requires a provider-verified email so unverified emails can never
 * hijack an existing account.
 */
export async function exchangeOAuthCodeForProfile(params: {
  provider: OAuthProvider;
  code: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<VerifiedOAuthProfile> {
  const creds = getOAuthCredentials(params.provider);
  if (!creds) throw new Error('provider_not_configured');

  if (params.provider === 'google') {
    const tokenRes = await fetchJsonWithTimeout('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: params.code,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: params.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: params.codeVerifier,
      }).toString(),
    });
    const tokenJson = (await tokenRes.json().catch(() => null)) as {
      access_token?: string;
    } | null;
    if (!tokenRes.ok || !tokenJson?.access_token) {
      throw new Error('token_exchange_failed');
    }

    const userRes = await fetchJsonWithTimeout('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    const userJson = (await userRes.json().catch(() => null)) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    } | null;
    if (!userRes.ok || !userJson?.sub || !userJson.email || userJson.email_verified !== true) {
      throw new Error('email_not_verified');
    }
    const email = userJson.email.trim().toLowerCase();
    return {
      provider: 'google',
      providerUserId: String(userJson.sub),
      email,
      name: (userJson.name || '').trim().slice(0, 120) || email.split('@')[0] || 'User',
    };
  }

  // GitHub
  const tokenRes = await fetchJsonWithTimeout('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code: params.code,
      redirect_uri: params.redirectUri,
    }),
  });
  const tokenJson = (await tokenRes.json().catch(() => null)) as {
    access_token?: string;
  } | null;
  if (!tokenRes.ok || !tokenJson?.access_token) {
    throw new Error('token_exchange_failed');
  }

  const ghHeaders = {
    Authorization: `Bearer ${tokenJson.access_token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Folio-AI-Notes',
  };

  const [userRes, emailsRes] = await Promise.all([
    fetchJsonWithTimeout('https://api.github.com/user', { headers: ghHeaders }),
    fetchJsonWithTimeout('https://api.github.com/user/emails', { headers: ghHeaders }),
  ]);
  const userJson = (await userRes.json().catch(() => null)) as {
    id?: number | string;
    name?: string | null;
    login?: string | null;
  } | null;
  const emailsJson = (await emailsRes.json().catch(() => null)) as Array<{
    email?: string;
    primary?: boolean;
    verified?: boolean;
  }> | null;

  if (!userRes.ok || !userJson?.id || !emailsRes.ok || !Array.isArray(emailsJson)) {
    throw new Error('profile_fetch_failed');
  }

  const verifiedEmail =
    emailsJson.find((e) => e.primary && e.verified && typeof e.email === 'string')?.email ||
    emailsJson.find((e) => e.verified && typeof e.email === 'string')?.email;
  if (!verifiedEmail) {
    throw new Error('email_not_verified');
  }

  const email = verifiedEmail.trim().toLowerCase();
  const displayName =
    (userJson.name || '').trim() ||
    (userJson.login || '').trim() ||
    email.split('@')[0] ||
    'User';

  return {
    provider: 'github',
    providerUserId: String(userJson.id),
    email,
    name: displayName.slice(0, 120),
  };
}
