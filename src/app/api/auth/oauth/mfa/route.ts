import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { apiError, assertSameOrigin, AuthError, readJson } from '@/lib/api';
import {
  createSession,
  isAdminRole,
  normalizeRole,
  pruneExpiredSessions,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/auth';
import { decryptSecret } from '@/lib/crypto';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import {
  OAUTH_MFA_COOKIE,
  oauthCookieOptions,
  unsealOAuthMfaChallenge,
} from '@/lib/oauth';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { sanitizeDisabledServices } from '@/lib/services';
import { normalizeTier } from '@/lib/tiers';
import { findMatchingRecoveryHashIndex, verifyTotpCode } from '@/lib/totp';

export const dynamic = 'force-dynamic';

const oauthMfaSchema = z.object({
  totpCode: z.string().trim().min(6, 'Enter your 6-digit authenticator or recovery code.').max(32),
});

/**
 * POST /api/auth/oauth/mfa — complete an OAuth sign-in for a 2FA-protected account.
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const cookieStore = await cookies();
    const challenge = unsealOAuthMfaChallenge(cookieStore.get(OAUTH_MFA_COOKIE)?.value);
    if (!challenge) {
      throw new AuthError(401, 'Your sign-in verification expired. Please sign in again.');
    }

    await enforceRateLimitKeyAsync(`auth:mfa:user:${challenge.userId}`, {
      max: 5,
      windowMs: 15 * 60 * 1000,
    });
    const { totpCode } = await readJson(req, oauthMfaSchema, 4_096);

    await ensureDatabaseReady();
    const user = await withTransaction(async (client) => {
      const res = await client.query<{
        id: string;
        email: string;
        name: string;
        role: string;
        tier: string;
        disabled_at: Date | null;
        disabled_services: unknown;
        mfa_enabled: boolean;
        mfa_secret_enc: string | null;
        mfa_recovery_hashes: string[] | null;
        mfa_last_totp_step: string | number | null;
      }>(
        `SELECT id, email, name, role, tier, disabled_at, disabled_services,
                COALESCE(mfa_enabled, false) AS mfa_enabled,
                mfa_secret_enc, mfa_recovery_hashes, mfa_last_totp_step
         FROM users WHERE id = $1 FOR UPDATE`,
        [challenge.userId]
      );
      const row = res.rows[0];
      if (!row || row.disabled_at) {
        throw new AuthError(403, 'This account is unavailable.');
      }
      if (!row.mfa_enabled) {
        return row;
      }

      const secret = decryptSecret(row.mfa_secret_enc);
      const lastUsedStep =
        row.mfa_last_totp_step !== null && row.mfa_last_totp_step !== undefined
          ? Number(row.mfa_last_totp_step)
          : null;
      const totpResult = secret
        ? verifyTotpCode(secret, totpCode, { lastUsedStep })
        : { valid: false, matchedStep: null };

      if (totpResult.valid && totpResult.matchedStep !== null) {
        await client.query(`UPDATE users SET mfa_last_totp_step = $1 WHERE id = $2`, [
          totpResult.matchedStep,
          row.id,
        ]);
        return row;
      }

      const hashes = Array.isArray(row.mfa_recovery_hashes) ? row.mfa_recovery_hashes : [];
      const recoveryIdx = findMatchingRecoveryHashIndex(totpCode, hashes);
      if (recoveryIdx >= 0) {
        const remaining = hashes.filter((_, i) => i !== recoveryIdx);
        await client.query(`UPDATE users SET mfa_recovery_hashes = $1::text[] WHERE id = $2`, [
          remaining,
          row.id,
        ]);
        return row;
      }

      throw new AuthError(401, 'Invalid two-factor authentication code.');
    });

    const token = await createSession(user.id);
    await getPool()
      .query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [user.id])
      .catch(() => {});
    void pruneExpiredSessions().catch(() => {});

    const role = normalizeRole(user.role, user.email);
    const tier = normalizeTier(user.tier);
    const res = NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role,
        tier,
        isAdmin: isAdminRole(role),
        isDefaultLocal: false,
        disabledServices: sanitizeDisabledServices(user.disabled_services),
        mfaEnabled: Boolean(user.mfa_enabled),
      },
    });
    res.cookies.set(OAUTH_MFA_COOKIE, '', { ...oauthCookieOptions(0), maxAge: 0 });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  } catch (err) {
    return apiError(err);
  }
}
