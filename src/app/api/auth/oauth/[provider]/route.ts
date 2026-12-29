import { NextResponse } from 'next/server';
import { apiError, HttpError } from '@/lib/api';
import {
  buildOAuthAuthorizeUrl,
  generateOAuthState,
  generatePkcePair,
  getOAuthCallbackUrl,
  getOAuthCredentials,
  OAUTH_STATE_COOKIE,
  oauthCookieOptions,
  parseOAuthProvider,
  sealOAuthState,
} from '@/lib/oauth';
import { enforceRateLimitAsync } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  context: { params: Promise<{ provider: string }> }
) {
  try {
    await enforceRateLimitAsync(req, 'auth:oauth:start:ip', {
      max: 20,
      windowMs: 5 * 60 * 1000,
    });

    const provider = parseOAuthProvider((await context.params).provider);
    if (!provider) {
      throw new HttpError(404, 'Unsupported sign-in provider.');
    }
    const creds = getOAuthCredentials(provider);
    if (!creds) {
      throw new HttpError(503, `${provider === 'google' ? 'Google' : 'GitHub'} sign-in is not configured.`);
    }

    const state = generateOAuthState();
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const redirectUri = getOAuthCallbackUrl(req, provider);
    const authorizeUrl = buildOAuthAuthorizeUrl({
      provider,
      clientId: creds.clientId,
      redirectUri,
      state,
      codeChallenge,
    });

    const res = NextResponse.redirect(authorizeUrl);
    res.cookies.set(
      OAUTH_STATE_COOKIE,
      sealOAuthState({ provider, state, codeVerifier }),
      oauthCookieOptions(600)
    );
    return res;
  } catch (err) {
    return apiError(err);
  }
}
