import crypto from 'crypto';
import { cookies, headers } from 'next/headers';
import { DEFAULT_USER_ID, ensureDatabaseReady, getPool } from './db';
import { AuthUser, UserRole } from './types';
import { normalizeTier } from './tiers';
import { sanitizeDisabledServices } from './services';
import { AuthError } from './api';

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

/**
 * Constant-time-ish guard for unknown accounts: performs the same scrypt work
 * so login timing does not reveal whether an email exists.
 */
export function burnPasswordCheck(password: string): void {
  const salt = '00000000000000000000000000000000';
  crypto.scryptSync(password, salt, 64);
}

export function sessionCookieOptions(maxAgeSeconds = SESSION_TTL_DAYS * 86400) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production' || process.env.FOLIO_COOKIE_SECURE === 'true',
    path: '/',
    maxAge: maxAgeSeconds,
  };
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
  try {
    await pool.query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [userId]);
  } catch (err) {
    console.warn(
      '[auth] Failed to update last_login_at:',
      err instanceof Error ? err.message : err
    );
  }
  return token;
}

/** Delete every active session for a user (e.g. after disable or admin sign-out). */
export async function revokeUserSessions(userId: string): Promise<number> {
  await ensureDatabaseReady();
  const res = await getPool().query(
    `DELETE FROM user_sessions WHERE user_id = $1`,
    [userId]
  );
  return res.rowCount ?? 0;
}

export async function deleteSessionByToken(token: string): Promise<void> {
  await ensureDatabaseReady();
  const pool = getPool();
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await pool.query(`DELETE FROM user_sessions WHERE token_hash = $1`, [tokenHash]);
}

export async function pruneExpiredSessions(): Promise<void> {
  await ensureDatabaseReady();
  await getPool().query(`DELETE FROM user_sessions WHERE expires_at <= now()`);
}

function isLoopbackAddress(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    clean === '127.0.0.1' ||
    clean === '::1' ||
    clean === '::ffff:127.0.0.1' ||
    clean === '0:0:0:0:0:0:0:1' ||
    clean === 'localhost'
  );
}

function isLoopbackHost(hostHeader: string | null | undefined): boolean {
  if (!hostHeader) return false;
  let host = hostHeader.trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    host = end >= 0 ? host.slice(1, end) : host;
  } else {
    host = host.split(':')[0];
  }
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1'
  );
}

export function isLocalModeEnabled(): boolean {
  return process.env.FOLIO_LOCAL_MODE === 'true';
}

export interface HeaderReader {
  get(name: string): string | null;
}

/**
 * Local mode is allowed only when explicitly enabled AND the request came
 * directly over loopback. Next.js may add forwarding headers for loopback
 * requests; those are accepted only when every forwarded value is loopback.
 */
export function isLocalModeRequest(headerReader?: HeaderReader): boolean {
  if (!isLocalModeEnabled()) return false;
  let h: HeaderReader | undefined = headerReader;
  if (!h) {
    try {
      h = headers() as unknown as HeaderReader;
    } catch {
      return false;
    }
  }
  if (h.get('forwarded')) return false;

  const xff = h.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0 || !parts.every(isLoopbackAddress)) return false;
  }
  const xfh = h.get('x-forwarded-host');
  if (xfh) {
    const first = xfh.split(',')[0]?.trim();
    if (!isLoopbackHost(first)) return false;
  }
  const xri = h.get('x-real-ip');
  if (xri && !isLoopbackAddress(xri)) return false;

  return isLoopbackHost(h.get('host'));
}

export function getLocalOwnerUser(): AuthUser {
  return {
    id: DEFAULT_USER_ID,
    email: 'local@folio.workspace',
    name: 'Local Owner',
    role: 'owner',
    tier: 'team',
    isAdmin: true,
    isDefaultLocal: true,
    disabledServices: [],
  };
}

function readSessionToken(): string | null {
  try {
    return cookies().get(SESSION_COOKIE)?.value || null;
  } catch {
    // Outside a request context (e.g. build-time/static analysis)
    return null;
  }
}

/**
 * Resolve a real session user from the cookie. Returns null for missing/invalid/
 * expired sessions. Database errors propagate so callers fail closed.
 */
export async function getSessionUser(): Promise<AuthUser | null> {
  const token = readSessionToken();
  if (!token) return null;
  await ensureDatabaseReady();
  const pool = getPool();
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const res = await pool.query<{
    id: string;
    email: string;
    name: string;
    role: string;
    tier: string;
    disabled_services: unknown;
  }>(
    `SELECT u.id, u.email, u.name, u.role, u.tier, u.disabled_services
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.disabled_at IS NULL
     LIMIT 1`,
    [tokenHash]
  );
  const row = res.rows[0];
  if (!row) return null;
  const role = normalizeRole(row.role, row.email);
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role,
    tier: normalizeTier(row.tier),
    isAdmin: isAdminRole(role),
    isDefaultLocal: false,
    disabledServices: sanitizeDisabledServices(row.disabled_services),
  };
}

/**
 * Returns the authenticated user, or the synthetic local owner only when
 * FOLIO_LOCAL_MODE=true and the request is loopback. Otherwise returns null.
 */
export async function getCurrentUser(): Promise<AuthUser | null> {
  const sessionUser = await getSessionUser();
  if (sessionUser) return sessionUser;
  if (isLocalModeRequest()) return getLocalOwnerUser();
  return null;
}

export async function requireUser(): Promise<AuthUser> {
  const user = await getCurrentUser();
  if (!user) {
    throw new AuthError(401, 'Authentication required.');
  }
  return user;
}

export async function getCurrentUserId(): Promise<string> {
  const user = await requireUser();
  return user.id;
}

export async function requireAdminUser(): Promise<AuthUser> {
  const user = await requireUser();
  if (!user.isAdmin) {
    throw new AuthError(403, 'Admin access required.');
  }
  return user;
}
