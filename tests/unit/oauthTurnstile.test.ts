import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildOAuthAuthorizeUrl,
  generateOAuthState,
  generatePkcePair,
  parseOAuthProvider,
  sealOAuthMfaChallenge,
  sealOAuthState,
  timingSafeEqualStr,
  unsealOAuthMfaChallenge,
  unsealOAuthState,
} from '@/lib/oauth';
import { isTurnstileEnabled, verifyTurnstileToken } from '@/lib/turnstile';
import { HttpError } from '@/lib/api';

const ENV_KEYS = [
  'TURNSTILE_SITE_KEY',
  'NEXT_PUBLIC_TURNSTILE_SITE_KEY',
  'TURNSTILE_SECRET_KEY',
  'FOLIO_ENCRYPTION_KEY',
] as const;

describe('Cloudflare Turnstile verification', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    delete process.env.TURNSTILE_SITE_KEY;
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    delete process.env.TURNSTILE_SECRET_KEY;
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it('skips cleanly when Turnstile env vars are not configured', async () => {
    expect(isTurnstileEnabled()).toBe(false);
    const req = new Request('https://folio-ai-notes.vercel.app/api/auth/login', { method: 'POST' });
    const res = await verifyTurnstileToken(req, undefined);
    expect(res).toEqual({ ok: true, skipped: true });
  });

  it('rejects missing token with 400 when Turnstile is enabled', async () => {
    process.env.TURNSTILE_SITE_KEY = '0x4AAAAA_site_key';
    process.env.TURNSTILE_SECRET_KEY = '0x4AAAAA_secret_key';
    expect(isTurnstileEnabled()).toBe(true);

    const req = new Request('https://folio-ai-notes.vercel.app/api/auth/login', { method: 'POST' });
    await expect(verifyTurnstileToken(req, '')).rejects.toMatchObject({
      status: 400,
    });
  });

  it('verifies valid token against Cloudflare siteverify endpoint', async () => {
    process.env.TURNSTILE_SITE_KEY = '0x4AAAAA_site_key';
    process.env.TURNSTILE_SECRET_KEY = '0x4AAAAA_secret_key';

    let capturedUrl = '';
    let capturedBody = '';
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const req = new Request('https://folio-ai-notes.vercel.app/api/auth/login', { method: 'POST' });
    const res = await verifyTurnstileToken(req, 'cf-valid-token-123', mockFetch);
    expect(res).toEqual({ ok: true });
    expect(capturedUrl).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    const params = new URLSearchParams(capturedBody);
    expect(params.get('secret')).toBe('0x4AAAAA_secret_key');
    expect(params.get('response')).toBe('cf-valid-token-123');
  });

  it('rejects failed verification with 400 and upstream outage with 502', async () => {
    process.env.TURNSTILE_SITE_KEY = '0x4AAAAA_site_key';
    process.env.TURNSTILE_SECRET_KEY = '0x4AAAAA_secret_key';
    const req = new Request('https://folio-ai-notes.vercel.app/api/auth/login', { method: 'POST' });

    const failFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ success: false, 'error-codes': ['invalid-input-response'] }), {
        status: 200,
      });
    await expect(verifyTurnstileToken(req, 'bad-token', failFetch)).rejects.toBeInstanceOf(
      HttpError
    );
    await expect(verifyTurnstileToken(req, 'bad-token', failFetch)).rejects.toMatchObject({
      status: 400,
    });

    const outageFetch: typeof fetch = async () => new Response('error', { status: 503 });
    await expect(verifyTurnstileToken(req, 'any-token', outageFetch)).rejects.toMatchObject({
      status: 502,
    });
  });
});

describe('OAuth helpers (Google PKCE & GitHub)', () => {
  const savedKey = process.env.FOLIO_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.FOLIO_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  });

  afterEach(() => {
    if (savedKey === undefined) delete process.env.FOLIO_ENCRYPTION_KEY;
    else process.env.FOLIO_ENCRYPTION_KEY = savedKey;
  });

  it('parses allowed OAuth provider names safely', () => {
    expect(parseOAuthProvider('google')).toBe('google');
    expect(parseOAuthProvider('GitHub')).toBe('github');
    expect(parseOAuthProvider('twitter')).toBeNull();
    expect(parseOAuthProvider('')).toBeNull();
    expect(parseOAuthProvider(null)).toBeNull();
  });

  it('generates RFC 7636 S256 PKCE verifier/challenge pairs', () => {
    const { codeVerifier, codeChallenge } = generatePkcePair();
    expect(codeVerifier.length).toBeGreaterThanOrEqual(43);
    const expected = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    expect(codeChallenge).toBe(expected);
  });

  it('seals and unseals OAuth state and MFA challenge cookies securely', () => {
    const state = generateOAuthState();
    const { codeVerifier } = generatePkcePair();
    const sealed = sealOAuthState({ provider: 'google', state, codeVerifier });
    const unsealed = unsealOAuthState(sealed);
    expect(unsealed).not.toBeNull();
    expect(unsealed?.provider).toBe('google');
    expect(unsealed?.state).toBe(state);
    expect(unsealed?.codeVerifier).toBe(codeVerifier);
    expect(unsealOAuthState(`${sealed}tampered`)).toBeNull();
    expect(unsealOAuthState(undefined)).toBeNull();

    const mfaCookie = sealOAuthMfaChallenge('user_123');
    expect(unsealOAuthMfaChallenge(mfaCookie)).toEqual({ userId: 'user_123' });
    expect(unsealOAuthMfaChallenge('not-valid')).toBeNull();
  });

  it('builds Google PKCE and GitHub authorize URLs with expected scopes', () => {
    const googleUrl = new URL(
      buildOAuthAuthorizeUrl({
        provider: 'google',
        clientId: 'g-client',
        redirectUri: 'https://folio-ai-notes.vercel.app/api/auth/oauth/google/callback',
        state: 'state-1',
        codeChallenge: 'challenge-1',
      })
    );
    expect(googleUrl.origin + googleUrl.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(googleUrl.searchParams.get('client_id')).toBe('g-client');
    expect(googleUrl.searchParams.get('code_challenge')).toBe('challenge-1');
    expect(googleUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(googleUrl.searchParams.get('scope')).toBe('openid email profile');

    const githubUrl = new URL(
      buildOAuthAuthorizeUrl({
        provider: 'github',
        clientId: 'gh-client',
        redirectUri: 'https://folio-ai-notes.vercel.app/api/auth/oauth/github/callback',
        state: 'state-2',
        codeChallenge: 'ignored',
      })
    );
    expect(githubUrl.origin + githubUrl.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(githubUrl.searchParams.get('client_id')).toBe('gh-client');
    expect(githubUrl.searchParams.get('scope')).toBe('read:user user:email');
  });

  it('compares state strings in constant time', () => {
    expect(timingSafeEqualStr('abc123', 'abc123')).toBe(true);
    expect(timingSafeEqualStr('abc123', 'abc124')).toBe(false);
    expect(timingSafeEqualStr('short', 'much-longer')).toBe(false);
  });
});
