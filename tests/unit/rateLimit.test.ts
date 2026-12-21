import { afterEach, describe, expect, it } from 'vitest';
import { consumeRateLimit, enforceRateLimitKey, resetRateLimitStore } from '@/lib/rateLimit';
import { TooManyRequestsError } from '@/lib/api';

afterEach(() => resetRateLimitStore());

describe('consumeRateLimit', () => {
  it('allows up to max requests then blocks within the window', () => {
    const cfg = { max: 3, windowMs: 1000 };
    const now = 10_000;
    expect(consumeRateLimit('k', cfg, now).allowed).toBe(true);
    expect(consumeRateLimit('k', cfg, now + 10).allowed).toBe(true);
    expect(consumeRateLimit('k', cfg, now + 20).allowed).toBe(true);
    const blocked = consumeRateLimit('k', cfg, now + 30);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
  });

  it('resets after the window passes', () => {
    const cfg = { max: 1, windowMs: 1000 };
    expect(consumeRateLimit('k2', cfg, 1000).allowed).toBe(true);
    expect(consumeRateLimit('k2', cfg, 1500).allowed).toBe(false);
    expect(consumeRateLimit('k2', cfg, 2001).allowed).toBe(true);
  });

  it('keeps separate keys independent', () => {
    const cfg = { max: 1, windowMs: 1000 };
    expect(consumeRateLimit('a', cfg, 1000).allowed).toBe(true);
    expect(consumeRateLimit('b', cfg, 1000).allowed).toBe(true);
    expect(consumeRateLimit('a', cfg, 1001).allowed).toBe(false);
  });

  it('enforceRateLimitKey throws TooManyRequestsError with retry-after', () => {
    const cfg = { max: 1, windowMs: 1000 };
    enforceRateLimitKey('k3', cfg, 5000);
    try {
      enforceRateLimitKey('k3', cfg, 5100);
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(TooManyRequestsError);
      expect((err as TooManyRequestsError).status).toBe(429);
      expect((err as TooManyRequestsError).headers?.['Retry-After']).toBeDefined();
    }
  });
});
