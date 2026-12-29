import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import {
  createSession,
  hashPasswordAsync,
  isAdminRole,
  normalizeRole,
  pruneExpiredSessions,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/auth';
import { assertSameOrigin, apiError, HttpError, readJson } from '@/lib/api';
import { resetPasswordSchema } from '@/lib/validation';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import { normalizeTier } from '@/lib/tiers';
import { sanitizeDisabledServices } from '@/lib/services';
import { hashResetToken, isPlausibleResetToken, isResetTokenExpired } from '@/lib/passwordReset';

export const dynamic = 'force-dynamic';

const INVALID_LINK = 'This reset link is invalid or has expired.';

interface ResetTokenRow {
  id: string;
  user_id: string;
  expires_at: Date | string;
  used_at: Date | string | null;
}

async function findValidToken(rawToken: string): Promise<ResetTokenRow | null> {
  if (!isPlausibleResetToken(rawToken)) return null;
  await ensureDatabaseReady();
  const res = await getPool().query<ResetTokenRow>(
    `SELECT id, user_id, expires_at, used_at
     FROM password_reset_tokens
     WHERE token_hash = $1
     LIMIT 1`,
    [hashResetToken(rawToken)]
  );
  const row = res.rows[0];
  if (!row) return null;
  if (row.used_at) return null;
  if (isResetTokenExpired(row.expires_at)) return null;
  return row;
}

/** GET ?token= — whether a reset link is still valid (for the reset page). */
export async function GET(req: Request) {
  try {
    const token = new URL(req.url).searchParams.get('token') || '';
    const valid = Boolean(await findValidToken(token));
    return NextResponse.json({ valid });
  } catch (err) {
    return apiError(err);
  }
}

/** POST — set a new password with a valid single-use token and sign the user in. */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    await enforceRateLimitAsync(req, 'auth:reset', { max: 10, windowMs: 15 * 60 * 1000 });
    const { token, password } = await readJson(req, resetPasswordSchema);

    const row = await findValidToken(token);
    if (!row) {
      throw new HttpError(400, INVALID_LINK);
    }

    const passwordHash = await hashPasswordAsync(password);
    const user = await withTransaction(async (client) => {
      // Re-check inside the transaction so two concurrent requests cannot both
      // redeem the same token.
      const locked = await client.query<ResetTokenRow>(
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

      const updated = await client.query<{
        id: string;
        email: string;
        name: string;
        role: string;
        tier: string;
        disabled_at: Date | null;
        disabled_services: unknown;
      }>(
        `UPDATE users SET password_hash = $1 WHERE id = $2
         RETURNING id, email, name, role, tier, disabled_at, disabled_services`,
        [passwordHash, current.user_id]
      );
      const u = updated.rows[0];
      if (!u) {
        throw new HttpError(400, INVALID_LINK);
      }
      if (u.disabled_at) {
        throw new HttpError(403, 'This account has been disabled. Contact your workspace administrator.');
      }

      await client.query(
        `UPDATE password_reset_tokens SET used_at = now() WHERE id = $1`,
        [current.id]
      );
      // Sign out every existing session; the caller receives a fresh one below.
      await client.query(`DELETE FROM user_sessions WHERE user_id = $1`, [u.id]);
      return u;
    });

    const sessionToken = await createSession(user.id);
    try {
      await pruneExpiredSessions();
    } catch (pruneErr) {
      console.warn(
        '[auth/reset-password] Failed to prune expired sessions:',
        pruneErr instanceof Error ? pruneErr.message : pruneErr
      );
    }

    const role = normalizeRole(user.role, user.email);
    const tier = normalizeTier(user.tier);
    const res = NextResponse.json({
      ok: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role,
        tier,
        isAdmin: isAdminRole(role),
        isDefaultLocal: false,
        disabledServices: sanitizeDisabledServices(user.disabled_services),
      },
    });
    res.cookies.set(SESSION_COOKIE, sessionToken, sessionCookieOptions());
    return res;
  } catch (err) {
    return apiError(err);
  }
}
