import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db';
import {
  createSession,
  hashPassword,
  isAdminRole,
  normalizeRole,
  pruneExpiredSessions,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/auth';
import { assertSameOrigin, apiError, HttpError, readJson } from '@/lib/api';
import { registerSchema } from '@/lib/validation';
import { enforceRateLimit } from '@/lib/rateLimit';
import { normalizeTier } from '@/lib/tiers';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    if (process.env.FOLIO_ALLOW_REGISTRATION === 'false') {
      throw new HttpError(403, 'Registration is disabled.');
    }
    enforceRateLimit(req, 'auth:register:ip', { max: 5, windowMs: 60 * 60 * 1000 });

    const { email, password, name: inputName } = await readJson(req, registerSchema);
    const name = inputName?.trim() || email.split('@')[0] || 'User';
    const passwordHash = hashPassword(password);

    const created = await withTransaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('folio_register'))`);

      const existing = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE lower(email) = $1 LIMIT 1`,
        [email]
      );
      if (existing.rows[0]) {
        throw new HttpError(409, 'An account with this email already exists.');
      }

      // Disabled placeholder rows (local owner / orphaned users created by migrations)
      // must not count as real accounts for first-user owner assignment.
      const countRes = await client.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM users WHERE password_hash <> '!disabled'`
      );
      const isFirstUser = Number(countRes.rows[0]?.total || 0) === 0;
      const initialRole = normalizeRole(isFirstUser ? 'owner' : 'member', email);

      const inserted = await client.query<{
        id: string;
        email: string;
        name: string;
        role: string;
        tier: string;
      }>(
        `INSERT INTO users (email, name, password_hash, role, tier)
         VALUES ($1, $2, $3, $4, 'personal')
         RETURNING id, email, name, role, tier`,
        [email, name, passwordHash, initialRole]
      );
      return inserted.rows[0];
    });

    const role = normalizeRole(created.role, created.email);
    const tier = normalizeTier(created.tier);
    const token = await createSession(created.id);
    try {
      await pruneExpiredSessions();
    } catch (pruneErr) {
      console.warn(
        '[auth/register] Failed to prune expired sessions:',
        pruneErr instanceof Error ? pruneErr.message : pruneErr
      );
    }

    const res = NextResponse.json({
      user: {
        id: created.id,
        email: created.email,
        name: created.name,
        role,
        tier,
        isAdmin: isAdminRole(role),
        isDefaultLocal: false,
      },
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  } catch (err) {
    if (err && typeof err === 'object' && (err as { code?: string }).code === '23505') {
      return apiError(new HttpError(409, 'An account with this email already exists.'));
    }
    return apiError(err);
  }
}
