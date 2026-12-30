import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import {
  hashPasswordAsync,
  pruneExpiredSessions,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/auth';
import { decryptSecret } from '@/lib/crypto';
import { assertSameOrigin, apiError, AuthError, HttpError, readJson } from '@/lib/api';
import { resetPasswordSchema } from '@/lib/validation';
import { enforceRateLimitAsync, enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { hashResetToken, isPlausibleResetToken, isResetTokenExpired } from '@/lib/passwordReset';
import { findMatchingRecoveryHashIndex, verifyTotpCode } from '@/lib/totp';

export const dynamic = 'force-dynamic';

const INVALID_LINK = 'This reset link is invalid or has expired.';

interface ResetTokenRow {
  id: string;
  user_id: string;
  expires_at: Date | string;
  used_at: Date | string | null;
  mfa_enabled: boolean;
}

async function findValidToken(rawToken: string): Promise<ResetTokenRow | null> {
  if (!isPlausibleResetToken(rawToken)) return null;
  await ensureDatabaseReady();
  const res = await getPool().query<ResetTokenRow>(
    `SELECT t.id, t.user_id, t.expires_at, t.used_at,
            COALESCE(u.mfa_enabled, false) AS mfa_enabled
     FROM password_reset_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1
       AND u.disabled_at IS NULL
     LIMIT 1`,
    [hashResetToken(rawToken)]
  );
  const row = res.rows[0];
  if (!row) return null;
  if (row.used_at) return null;
  if (isResetTokenExpired(row.expires_at)) return null;
  return row;
}

/** GET ?token= — whether a reset link is still valid and whether 2FA is required. */
export async function GET(req: Request) {
  try {
    const token = new URL(req.url).searchParams.get('token') || '';
    const row = await findValidToken(token);
    return NextResponse.json(
      {
        valid: Boolean(row),
        ...(row ? { mfaRequired: Boolean(row.mfa_enabled) } : {}),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return apiError(err);
  }
}

/**
 * POST — set a new password with a valid single-use reset token.
 * Per OWASP Forgot Password / MFA Cheat Sheets & NIST SP 800-63B:
 *   1. If 2FA is enabled on the account, require a valid TOTP or recovery code
 *      before allowing the password change.
 *   2. Revoke all existing sessions and clear any active session cookie.
 *   3. Never auto-sign the user in — require a fresh sign-in with the new
 *      password (and 2FA).
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    await enforceRateLimitAsync(req, 'auth:reset', { max: 10, windowMs: 15 * 60 * 1000 });
    const { token, password, totpCode } = await readJson(req, resetPasswordSchema);

    const row = await findValidToken(token);
    if (!row) {
      throw new HttpError(400, INVALID_LINK);
    }

    if (row.mfa_enabled) {
      const providedCode = (totpCode || '').trim();
      if (!providedCode) {
        return NextResponse.json(
          {
            mfaRequired: true,
            error: 'Enter your 6-digit authenticator code or a recovery code to reset your password.',
          },
          { status: 401, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      await enforceRateLimitKeyAsync(`auth:mfa:user:${row.user_id}`, {
        max: 5,
        windowMs: 15 * 60 * 1000,
      });
    }

    const passwordHash = await hashPasswordAsync(password);
    const mfaEnabled = await withTransaction(async (client) => {
      // Re-check inside the transaction so two concurrent requests cannot both
      // redeem the same token.
      const locked = await client.query<{
        id: string;
        user_id: string;
        expires_at: Date | string;
        used_at: Date | string | null;
      }>(
        `SELECT id, user_id, expires_at, used_at
         FROM password_reset_tokens
         WHERE id = $1
         FOR UPDATE`,
        [row.id]
      );
      const current = locked.rows[0];
      if (!current || current.used_at || isResetTokenExpired(current.expires_at)) {
        throw new HttpError(400, INVALID_LINK);
      }

      const userRes = await client.query<{
        id: string;
        disabled_at: Date | null;
        mfa_enabled: boolean;
        mfa_secret_enc: string | null;
        mfa_recovery_hashes: string[] | null;
        mfa_last_totp_step: string | number | null;
      }>(
        `SELECT id, disabled_at,
                COALESCE(mfa_enabled, false) AS mfa_enabled,
                mfa_secret_enc, mfa_recovery_hashes, mfa_last_totp_step
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [current.user_id]
      );
      const u = userRes.rows[0];
      if (!u) {
        throw new HttpError(400, INVALID_LINK);
      }
      if (u.disabled_at) {
        throw new HttpError(403, 'This account has been disabled. Contact your workspace administrator.');
      }

      if (u.mfa_enabled) {
        const providedCode = (totpCode || '').trim();
        if (!providedCode) {
          throw new AuthError(
            401,
            'Enter your 6-digit authenticator code or a recovery code to reset your password.'
          );
        }
        const secret = decryptSecret(u.mfa_secret_enc);
        const lastUsedStep =
          u.mfa_last_totp_step !== null && u.mfa_last_totp_step !== undefined
            ? Number(u.mfa_last_totp_step)
            : null;
        const totpResult = secret
          ? verifyTotpCode(secret, providedCode, { lastUsedStep })
          : { valid: false, matchedStep: null };

        if (totpResult.valid && totpResult.matchedStep !== null) {
          await client.query(
            `UPDATE users SET mfa_last_totp_step = $1 WHERE id = $2`,
            [totpResult.matchedStep, u.id]
          );
        } else {
          const hashes = Array.isArray(u.mfa_recovery_hashes) ? u.mfa_recovery_hashes : [];
          const matchIdx = findMatchingRecoveryHashIndex(providedCode, hashes);
          if (matchIdx >= 0) {
            const remaining = hashes.filter((_, idx) => idx !== matchIdx);
            await client.query(
              `UPDATE users SET mfa_recovery_hashes = $1::text[] WHERE id = $2`,
              [remaining, u.id]
            );
          } else {
            throw new AuthError(401, 'Invalid authentication or recovery code.');
          }
        }
      }

      await client.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [
        passwordHash,
        u.id,
      ]);
      await client.query(
        `UPDATE password_reset_tokens SET used_at = now() WHERE id = $1`,
        [current.id]
      );
      // Invalidate every existing session across all devices.
      await client.query(`DELETE FROM user_sessions WHERE user_id = $1`, [u.id]);
      return Boolean(u.mfa_enabled);
    });

    try {
      await pruneExpiredSessions();
    } catch (pruneErr) {
      console.warn(
        '[auth/reset-password] Failed to prune expired sessions:',
        pruneErr instanceof Error ? pruneErr.message : pruneErr
      );
    }

    // Do NOT issue a session cookie — clear any stale cookie and require fresh sign-in (+ 2FA).
    const res = NextResponse.json(
      {
        ok: true,
        requiresSignIn: true,
        mfaEnabled,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
    res.cookies.set(SESSION_COOKIE, '', { ...sessionCookieOptions(), maxAge: 0 });
    return res;
  } catch (err) {
    return apiError(err);
  }
}
