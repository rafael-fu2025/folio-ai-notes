import { describe, expect, it } from 'vitest';
import {
  RESET_TOKEN_TTL_MINUTES,
  generateResetToken,
  hashResetToken,
  isPlausibleResetToken,
  isResetTokenExpired,
  resetTokenExpiry,
} from '@/lib/passwordReset';

describe('password reset token helpers', () => {
  it('generates unique URL-safe tokens and hashes them deterministically', () => {
    const a = generateResetToken();
    const b = generateResetToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(hashResetToken(a)).toBe(hashResetToken(a));
    expect(hashResetToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashResetToken(a)).not.toBe(hashResetToken(b));
    expect(hashResetToken(a)).not.toContain(a);
  });

  it('sets expiry RESET_TOKEN_TTL_MINUTES ahead', () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const expiry = resetTokenExpiry(now);
    expect(expiry.getTime() - now).toBe(RESET_TOKEN_TTL_MINUTES * 60 * 1000);
    expect(RESET_TOKEN_TTL_MINUTES).toBe(30);
  });

  it('detects expired, missing, and invalid expiry values', () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    expect(isResetTokenExpired(new Date(now - 1), now)).toBe(true);
    expect(isResetTokenExpired(new Date(now + 1000), now)).toBe(false);
    expect(isResetTokenExpired(null, now)).toBe(true);
    expect(isResetTokenExpired('not-a-date', now)).toBe(true);
  });

  it('validates plausible raw tokens', () => {
    expect(isPlausibleResetToken(generateResetToken())).toBe(true);
    expect(isPlausibleResetToken('short')).toBe(false);
    expect(isPlausibleResetToken('')).toBe(false);
    expect(isPlausibleResetToken(null)).toBe(false);
    expect(isPlausibleResetToken('x'.repeat(201))).toBe(false);
  });
});
