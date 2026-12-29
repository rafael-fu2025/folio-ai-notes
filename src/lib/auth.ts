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
  if (role === 'owner' || role === 'admin') return role;
  // Never auto-escalate an unverified email to owner in production (F-17).
  // In non-production local development, FOLIO_ADMIN_EMAIL convenience still works.
  if (process.env.NODE_ENV !== 'production') {
    const adminEmail = (process.env.FOLIO_ADMIN_EMAIL || '').trim().toLowerCase();
    if (adminEmail && email && email.trim().toLowerCase() === adminEmail) {
      return 'owner';
    }
  }
  return 'member';
}

export function isAdminRole(role: UserRole): boolean {
  return role === 'owner' || role === 'admin';
}

function scryptAsync(password: string, salt: string, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scryptAsync(password, salt, 64)).toString('hex');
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

export async function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const derived = await scryptAsync(password, salt, 64);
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

export async function burnPasswordCheckAsync(password: string): Promise<void> {
  const salt = '00000000000000000000000000000000';
  await scryptAsync(password, salt, 64);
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

export type AuthEnv = Record<string, string | undefined>;

export function isLocalModeEnabled(env: AuthEnv = process.env): boolean {
  if (env.FOLIO_LOCAL_MODE !== 'true') return false;
  // Never allow anonymous local-owner mode on hosted/cloud environments like Vercel.
  if (env.VERCEL === '1' || Boolean(env.VERCEL_ENV)) return false;
  // In production builds, require an explicit secondary opt-in and loopback-only binding
  // (`npm run start:local` -> `next start -H 127.0.0.1`) so accidental production exposure
  // cannot be bypassed via spoofed Host/X-Forwarded-For headers (F-01).
  if (env.NODE_ENV === 'production' && env.FOLIO_ALLOW_LOCAL_MODE_IN_PROD !== 'true') {
    return false;
  }
  return true;
}

export interface HeaderReader {
  get(name: string): string | null;
}

export interface LocalModeCheckOptions {
  /** Authoritative peer socket IP when available (rejects non-loopback regardless of headers). */
  peerAddress?: string | null;
  env?: AuthEnv;
}

/**
 * Local mode is allowed only when explicitly enabled (never on Vercel, and
 * disabled by default in production), the peer socket (when known) is loopback,
 * and no proxy forwarding headers indicate a remote client.
 */
export function isLocalModeRequest(
  headerReader: HeaderReader,
  opts: LocalModeCheckOptions = {}
): boolean {
  if (!isLocalModeEnabled(opts.env)) return false;
  if (opts.peerAddress !== undefined && opts.peerAddress !== null) {
    if (!isLoopbackAddress(opts.peerAddress)) return false;
  }
  const h = headerReader;
  if (h.get('forwarded')) return false;
  if (h.get('x-vercel-forwarded-for') || h.get('cf-connecting-ip') || h.get('true-client-ip')) {
    return false;
  }

  const xff = h.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length !== 1 || !isLoopbackAddress(parts[0])) return false;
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

export async function isCurrentRequestLocalMode(): Promise<boolean> {
  if (!isLocalModeEnabled()) return false;
  try {
    const h = await headers();
    return isLocalModeRequest(h);
  } catch {
    return false;
  }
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

async function readSessionToken(): Promise<string | null> {
  try {
    const store = await cookies();
    return store.get(SESSION_COOKIE)?.value || null;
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
  const token = await readSessionToken();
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
    mfa_enabled: boolean;
  }>(
    `SELECT u.id, u.email, u.name, u.role, u.tier, u.disabled_services,
            COALESCE(u.mfa_enabled, false) AS mfa_enabled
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
    mfaEnabled: Boolean(row.mfa_enabled),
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
  if (await isCurrentRequestLocalMode()) return getLocalOwnerUser();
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
