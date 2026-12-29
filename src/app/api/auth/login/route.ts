import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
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
import { assertSameOrigin, AuthError, apiError, readJson } from '@/lib/api';
import { loginSchema } from '@/lib/validation';
import { enforceRateLimitAsync, enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { normalizeTier } from '@/lib/tiers';
import { sanitizeDisabledServices } from '@/lib/services';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    await enforceRateLimitAsync(req, 'auth:login:ip', { max: 10, windowMs: 5 * 60 * 1000 });
    const { email, password } = await readJson(req, loginSchema);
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
    }>(
      `SELECT id, email, name, role, tier, password_hash, disabled_at, disabled_services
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
        disabledServices,
      },
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  } catch (err) {
    return apiError(err);
  }
}
