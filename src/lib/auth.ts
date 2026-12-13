import crypto from 'crypto';
import { cookies } from 'next/headers';
import { DEFAULT_USER_ID, ensureDatabaseReady, getPool } from './db';
import { AuthUser, UserRole } from './types';
import { normalizeTier } from './tiers';

export const SESSION_COOKIE = 'folio_session';
const SESSION_TTL_DAYS = 30;

export function normalizeRole(role?: string | null, email?: string | null): UserRole {
  const adminEmail = (process.env.FOLIO_ADMIN_EMAIL || '').trim().toLowerCase();
  if (adminEmail && email && email.trim().toLowerCase() === adminEmail) {
    return 'owner';
  }
  if (role === 'owner' || role === 'admin') return role;
  return 'member';
}

export function isAdminRole(role: UserRole): boolean {
  return role === 'owner' || role === 'admin';
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export async function createSession(userId: string): Promise<string> {
  await ensureDatabaseReady();
  const pool = getPool();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86400 * 1000);
  await pool.query(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
    [userId, tokenHash, expiresAt.toISOString()]
  );
  return token;
}

export async function deleteSessionByToken(token: string): Promise<void> {
  await ensureDatabaseReady();
  const pool = getPool();
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await pool.query(`DELETE FROM user_sessions WHERE token_hash = $1`, [tokenHash]);
}

export async function getCurrentUser(): Promise<AuthUser> {
  try {
    const cookieStore = cookies();
    const token = cookieStore.get(SESSION_COOKIE)?.value;
    if (token) {
      await ensureDatabaseReady();
      const pool = getPool();
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const res = await pool.query<{ id: string; email: string; name: string; role: string; tier: string }>(
        `SELECT u.id, u.email, u.name, u.role, u.tier
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now()
         LIMIT 1`,
        [tokenHash]
      );
      if (res.rows[0]) {
        const role = normalizeRole(res.rows[0].role, res.rows[0].email);
        return {
          id: res.rows[0].id,
          email: res.rows[0].email,
          name: res.rows[0].name,
          role,
          tier: normalizeTier(res.rows[0].tier),
          isAdmin: isAdminRole(role),
          isDefaultLocal: false,
        };
      }
    }
  } catch {
    // Fall back to default local workspace when outside request context or DB not ready
  }

  return {
    id: DEFAULT_USER_ID,
    email: 'local@folio.workspace',
    name: 'Local Owner',
    role: 'owner',
    tier: 'team',
    isAdmin: true,
    isDefaultLocal: true,
  };
}

export async function getCurrentUserId(): Promise<string> {
  const user = await getCurrentUser();
  return user.id;
}

export async function requireAdminUser(): Promise<AuthUser | null> {
  const user = await getCurrentUser();
  return user.isAdmin ? user : null;
}
