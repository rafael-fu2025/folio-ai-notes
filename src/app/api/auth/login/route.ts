import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import {
  burnPasswordCheckAsync,
  createSession,
  isAdminRole,
  normalizeRole,
  pruneExpiredSessions,
  SESSION_COOKIE,
  sessionCookieOptions,
  verifyPasswordAsync,
} from '@/lib/auth';
import { decryptSecret } from '@/lib/crypto';
import { assertSameOrigin, AuthError, apiError, readJson } from '@/lib/api';
import { loginSchema } from '@/lib/validation';
import { enforceRateLimitAsync, enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { normalizeTier } from '@/lib/tiers';
import { sanitizeDisabledServices } from '@/lib/services';
import { findMatchingRecoveryHashIndex, verifyTotpCode } from '@/lib/totp';
import { verifyTurnstileToken } from '@/lib/turnstile';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    await enforceRateLimitAsync(req, 'auth:login:ip', { max: 10, windowMs: 5 * 60 * 1000 });
    const { email, password, totpCode, turnstileToken } = await readJson(req, loginSchema);
    await verifyTurnstileToken(req, turnstileToken);
    await enforceRateLimitKeyAsync(`auth:login:email:${email}`, { max: 5, windowMs: 15 * 60 * 1000 });

    await ensureDatabaseReady();
    const pool = getPool();
    const found = await pool.query<{
      id: string;
      email: string;
      name: string;
      role: string;
      tier: string;
      password_hash: string;
      disabled_at: Date | null;
      disabled_services: unknown;
      mfa_enabled: boolean;
    }>(
      `SELECT id, email, name, role, tier, password_hash, disabled_at, disabled_services,
              COALESCE(mfa_enabled, false) AS mfa_enabled
       FROM users
       WHERE lower(email) = $1
       LIMIT 1`,
      [email]
    );

    const user = found.rows[0];
    if (!user) {
      await burnPasswordCheckAsync(password);
      throw new AuthError(401, 'Invalid email or password.');
    }
    if (!(await verifyPasswordAsync(password, user.password_hash))) {
      throw new AuthError(401, 'Invalid email or password.');
    }
    if (user.disabled_at) {
      throw new AuthError(
        403,
        'This account has been disabled. Contact your workspace administrator.'
      );
    }

    if (user.mfa_enabled) {
      const providedCode = (totpCode || '').trim();
      if (!providedCode) {
        return NextResponse.json({ mfaRequired: true }, { status: 200 });
      }
      await enforceRateLimitKeyAsync(`auth:mfa:user:${user.id}`, {
        max: 5,
        windowMs: 15 * 60 * 1000,
      });

      await withTransaction(async (client) => {
        const locked = await client.query<{
          mfa_secret_enc: string | null;
          mfa_recovery_hashes: string[] | null;
          mfa_last_totp_step: string | number | null;
        }>(
          `SELECT mfa_secret_enc, mfa_recovery_hashes, mfa_last_totp_step
           FROM users WHERE id = $1 FOR UPDATE`,
          [user.id]
        );
        const row = locked.rows[0];
        const secret = decryptSecret(row?.mfa_secret_enc);
        const lastUsedStep =
          row?.mfa_last_totp_step !== null && row?.mfa_last_totp_step !== undefined
            ? Number(row.mfa_last_totp_step)
            : null;
        const totpResult = secret
          ? verifyTotpCode(secret, providedCode, { lastUsedStep })
          : { valid: false, matchedStep: null };

        if (totpResult.valid && totpResult.matchedStep !== null) {
          await client.query(
            `UPDATE users SET mfa_last_totp_step = $1 WHERE id = $2`,
            [totpResult.matchedStep, user.id]
          );
          return;
        }

        const hashes = Array.isArray(row?.mfa_recovery_hashes) ? row.mfa_recovery_hashes : [];
        const matchIdx = findMatchingRecoveryHashIndex(providedCode, hashes);
        if (matchIdx >= 0) {
          const remaining = hashes.filter((_, idx) => idx !== matchIdx);
          await client.query(
            `UPDATE users SET mfa_recovery_hashes = $1::text[] WHERE id = $2`,
            [remaining, user.id]
          );
          return;
        }

        throw new AuthError(401, 'Invalid authentication code.');
      });
    }

    const role = normalizeRole(user.role, user.email);
    const tier = normalizeTier(user.tier);
    const disabledServices = sanitizeDisabledServices(user.disabled_services);
    const token = await createSession(user.id);
    try {
      await pruneExpiredSessions();
    } catch (pruneErr) {
      console.warn(
        '[auth/login] Failed to prune expired sessions:',
        pruneErr instanceof Error ? pruneErr.message : pruneErr
      );
    }

    const res = NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role,
        tier,
        isAdmin: isAdminRole(role),
        isDefaultLocal: false,
        mfaEnabled: Boolean(user.mfa_enabled),
        disabledServices,
      },
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  } catch (err) {
    return apiError(err);
  }
}
