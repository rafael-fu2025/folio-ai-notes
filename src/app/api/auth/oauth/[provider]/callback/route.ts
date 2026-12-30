import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  createSession,
  normalizeRole,
  pruneExpiredSessions,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/auth';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { getAppOrigin, isEmailConfigured } from '@/lib/email/config';
import { welcomeEmail } from '@/lib/email/templates';
import { recordEmailDelivery } from '@/lib/email/logs';
import { sendEmail } from '@/lib/email/transport';
import {
  exchangeOAuthCodeForProfile,
  getOAuthCallbackUrl,
  OAUTH_MFA_COOKIE,
  OAUTH_STATE_COOKIE,
  oauthCookieOptions,
  parseOAuthProvider,
  sealOAuthMfaChallenge,
  timingSafeEqualStr,
  unsealOAuthState,
} from '@/lib/oauth';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import { isRegistrationEnabled } from '@/lib/registrationPolicy';

export const dynamic = 'force-dynamic';

function redirectWithError(req: Request, code: string): NextResponse {
  const origin = getAppOrigin(req).replace(/\/+$/, '');
  const res = NextResponse.redirect(`${origin}/?auth_error=${encodeURIComponent(code)}`);
  res.cookies.set(OAUTH_STATE_COOKIE, '', { ...oauthCookieOptions(0), maxAge: 0 });
  return res;
}

export async function GET(
  req: Request,
  context: { params: Promise<{ provider: string }> }
) {
  try {
    await enforceRateLimitAsync(req, 'auth:oauth:callback:ip', {
      max: 20,
      windowMs: 5 * 60 * 1000,
    });

    const provider = parseOAuthProvider((await context.params).provider);
    if (!provider) return redirectWithError(req, 'unsupported_provider');

    const url = new URL(req.url);
    if (url.searchParams.get('error')) {
      return redirectWithError(req, 'oauth_cancelled');
    }
    const code = (url.searchParams.get('code') || '').trim();
    const state = (url.searchParams.get('state') || '').trim();
    if (!code || !state) {
      return redirectWithError(req, 'oauth_invalid_callback');
    }

    const cookieStore = await cookies();
    const sealedState = cookieStore.get(OAUTH_STATE_COOKIE)?.value;
    const stored = unsealOAuthState(sealedState);
    if (
      !stored ||
      stored.provider !== provider ||
      !timingSafeEqualStr(stored.state, state)
    ) {
      return redirectWithError(req, 'oauth_state_mismatch');
    }

    const redirectUri = getOAuthCallbackUrl(req, provider);
    let profile;
    try {
      profile = await exchangeOAuthCodeForProfile({
        provider,
        code,
        redirectUri,
        codeVerifier: stored.codeVerifier,
      });
    } catch (err) {
      const codeName = err instanceof Error ? err.message : 'oauth_failed';
      return redirectWithError(req, codeName);
    }

    await ensureDatabaseReady();
    const outcome = await withTransaction(async (client) => {
      // 1. Existing linked OAuth identity
      const linked = await client.query<{
        id: string;
        email: string;
        name: string;
        role: string;
        disabled_at: Date | null;
        mfa_enabled: boolean;
      }>(
        `SELECT u.id, u.email, u.name, u.role, u.disabled_at,
                COALESCE(u.mfa_enabled, false) AS mfa_enabled
         FROM user_oauth_accounts oa
         JOIN users u ON u.id = oa.user_id
         WHERE oa.provider = $1 AND oa.provider_user_id = $2
         LIMIT 1`,
        [provider, profile.providerUserId]
      );

      if (linked.rows[0]) {
        const u = linked.rows[0];
        if (u.disabled_at) return { error: 'account_disabled' as const };
        return { user: u, isNew: false };
      }

      // 2. Match existing account by provider-verified email
      const byEmail = await client.query<{
        id: string;
        email: string;
        name: string;
        role: string;
        password_hash: string;
        disabled_at: Date | null;
        mfa_enabled: boolean;
      }>(
        `SELECT id, email, name, role, password_hash, disabled_at,
                COALESCE(mfa_enabled, false) AS mfa_enabled
         FROM users
         WHERE lower(email) = $1 AND password_hash <> '!disabled'
         LIMIT 1`,
        [profile.email]
      );

      if (byEmail.rows[0]) {
        const u = byEmail.rows[0];
        if (u.disabled_at) return { error: 'account_disabled' as const };
        await client.query(
          `INSERT INTO user_oauth_accounts (user_id, provider, provider_user_id, email)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (provider, provider_user_id) DO NOTHING`,
          [u.id, provider, profile.providerUserId, profile.email]
        );
        return { user: u, isNew: false };
      }

      // 3. New account creation (must respect FOLIO_ALLOW_REGISTRATION)
      if (!isRegistrationEnabled()) {
        return { error: 'registration_disabled' as const };
      }

      const unloginableHash = `!oauth:${crypto.randomBytes(24).toString('hex')}`;
      const initialRole = normalizeRole('member', profile.email);
      const inserted = await client.query<{
        id: string;
        email: string;
        name: string;
        role: string;
        mfa_enabled: boolean;
      }>(
        `INSERT INTO users (email, name, password_hash, role, tier)
         VALUES ($1, $2, $3, $4, 'personal')
         RETURNING id, email, name, role, COALESCE(mfa_enabled, false) AS mfa_enabled`,
        [profile.email, profile.name, unloginableHash, initialRole]
      );
      const created = inserted.rows[0];
      await client.query(
        `INSERT INTO user_oauth_accounts (user_id, provider, provider_user_id, email)
         VALUES ($1, $2, $3, $4)`,
        [created.id, provider, profile.providerUserId, profile.email]
      );
      return { user: created, isNew: true };
    });

    if ('error' in outcome && typeof outcome.error === 'string') {
      return redirectWithError(req, outcome.error);
    }

    const origin = getAppOrigin(req).replace(/\/+$/, '');

    // Enforce TOTP 2FA if enabled on the account before issuing a full session.
    if (outcome.user.mfa_enabled) {
      const res = NextResponse.redirect(`${origin}/?oauth_mfa=1`);
      res.cookies.set(OAUTH_STATE_COOKIE, '', { ...oauthCookieOptions(0), maxAge: 0 });
      res.cookies.set(
        OAUTH_MFA_COOKIE,
        sealOAuthMfaChallenge(outcome.user.id),
        oauthCookieOptions(300)
      );
      return res;
    }

    const token = await createSession(outcome.user.id);
    await getPool()
      .query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [outcome.user.id])
      .catch(() => {});
    void pruneExpiredSessions().catch(() => {});

    if (outcome.isNew) {
      if (isEmailConfigured()) {
        const rendered = welcomeEmail({ name: outcome.user.name, appUrl: origin });
        await sendEmail({
          to: outcome.user.email,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          attachments: rendered.attachments,
          category: 'welcome',
          actorUserId: outcome.user.id,
          targetUserId: outcome.user.id,
        }).catch(() => {});
      } else {
        await recordEmailDelivery({
          category: 'welcome',
          status: 'skipped',
          recipient: outcome.user.email,
          subject: 'Welcome to Folio',
          errorCode: 'NOT_CONFIGURED',
          errorSummary: 'SMTP email is not configured (set SMTP_USER and SMTP_PASS).',
          actorUserId: outcome.user.id,
          targetUserId: outcome.user.id,
        });
      }
    }

    const res = NextResponse.redirect(`${origin}/`);
    res.cookies.set(OAUTH_STATE_COOKIE, '', { ...oauthCookieOptions(0), maxAge: 0 });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  } catch (err) {
    console.error('[auth/oauth/callback] failed:', err instanceof Error ? err.message : err);
    return redirectWithError(req, 'oauth_failed');
  }
}
