import crypto from 'node:crypto';

/** How long a password reset link stays valid. */
export const RESET_TOKEN_TTL_MINUTES = 30;

/** Generate a random, URL-safe reset token (returned to the user once). */
export function generateResetToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** Only the SHA-256 hash is stored in the database. */
export function hashResetToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || '').trim()).digest('hex');
}

export function resetTokenExpiry(now: number = Date.now()): Date {
  return new Date(now + RESET_TOKEN_TTL_MINUTES * 60 * 1000);
}

export function isResetTokenExpired(expiresAt: string | Date | null | undefined, now: number = Date.now()): boolean {
  if (!expiresAt) return true;
  const ms = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
  if (!Number.isFinite(ms)) return true;
  return ms <= now;
}

/** Basic sanity check for a raw token from a URL before hashing. */
export function isPlausibleResetToken(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.trim().length >= 20 && raw.trim().length <= 200;
}
