import { describe, expect, it } from 'vitest';
import {
  classifyGeminiClose,
  computeReconnectDelay,
  HEALTHY_UPTIME_RESET_MS,
  isRetryableTokenStatus,
  nextGoAwayDelayMs,
  orderItemsWithAvoidHint,
  parseGoAwayTimeLeftMs,
  parseRetryAfterMs,
  PcmRingBuffer,
  RECONNECT_MAX_MS,
  shouldResetAttempts,
} from '@/lib/geminiReconnect';

describe('classifyGeminiClose', () => {
  it('never retries intentional stops', () => {
    expect(classifyGeminiClose({ code: 1000, reason: 'stopped', intentional: true })).toEqual({
      retry: false,
      rotateKey: false,
      category: 'intentional',
    });
  });

  it('treats GoAway closes as retryable without rotating keys', () => {
    expect(classifyGeminiClose({ code: 1000, reason: 'goaway' })).toEqual({
      retry: true,
      rotateKey: false,
      category: 'goaway',
    });
  });

  it('retries abnormal/restart closes and rotates on 1011/1013/quota/auth', () => {
    expect(classifyGeminiClose({ code: 1006 })).toMatchObject({ retry: true, rotateKey: false });
    expect(classifyGeminiClose({ code: 1012 })).toMatchObject({ retry: true, rotateKey: false });
    expect(classifyGeminiClose({ code: 1011 })).toMatchObject({ retry: true, rotateKey: true });
    expect(classifyGeminiClose({ code: 1013 })).toMatchObject({ retry: true, rotateKey: true });
    expect(classifyGeminiClose({ code: 1008, reason: 'invalid token' })).toMatchObject({
      retry: true,
      rotateKey: true,
      category: 'auth',
    });
    expect(classifyGeminiClose({ code: 1006, reason: 'RESOURCE_EXHAUSTED quota' })).toMatchObject({
      retry: true,
      rotateKey: true,
      category: 'quota',
    });
  });

  it('handles app-defined 4000 (setup timeout) and 4001 (quota) close codes', () => {
    expect(classifyGeminiClose({ code: 4000, reason: 'setup_timeout' })).toEqual({
      retry: true,
      rotateKey: false,
      category: 'transient',
    });
    expect(classifyGeminiClose({ code: 4001, reason: 'quota_error' })).toEqual({
      retry: true,
      rotateKey: true,
      category: 'quota',
    });
  });
});

describe('parseRetryAfterMs', () => {
  it('parses integer seconds and clamps to 1s..60s', () => {
    expect(parseRetryAfterMs('10')).toBe(10_000);
    expect(parseRetryAfterMs(' 3 ')).toBe(3_000);
    expect(parseRetryAfterMs('0')).toBe(1_000);
    expect(parseRetryAfterMs('120')).toBe(60_000);
  });

  it('returns null for missing or invalid headers', () => {
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs('')).toBeNull();
    expect(parseRetryAfterMs('abc')).toBeNull();
    expect(parseRetryAfterMs('-5')).toBeNull();
  });
});

describe('computeReconnectDelay', () => {
  it('doubles exponentially up to RECONNECT_MAX_MS', () => {
    const opts = { baseMs: 500, maxMs: 30_000, jitterRatio: 0 };
    expect(computeReconnectDelay(0, opts)).toBe(500);
    expect(computeReconnectDelay(1, opts)).toBe(1000);
    expect(computeReconnectDelay(2, opts)).toBe(2000);
    expect(computeReconnectDelay(3, opts)).toBe(4000);
    expect(computeReconnectDelay(4, opts)).toBe(8000);
    expect(computeReconnectDelay(6, opts)).toBe(RECONNECT_MAX_MS);
    expect(computeReconnectDelay(20, opts)).toBe(RECONNECT_MAX_MS);
  });

  it('applies symmetric jitter within bounds', () => {
    expect(computeReconnectDelay(2, { baseMs: 500, jitterRatio: 0.25, random: () => 0 })).toBe(1500);
    expect(computeReconnectDelay(2, { baseMs: 500, jitterRatio: 0.25, random: () => 1 })).toBe(2500);
  });
});

describe('shouldResetAttempts and GoAway helpers', () => {
  it('resets attempts only after sustained uptime', () => {
    expect(shouldResetAttempts(HEALTHY_UPTIME_RESET_MS - 1)).toBe(false);
    expect(shouldResetAttempts(HEALTHY_UPTIME_RESET_MS)).toBe(true);
  });

  it('parses GoAway timeLeft durations', () => {
    expect(parseGoAwayTimeLeftMs('10s')).toBe(10_000);
    expect(parseGoAwayTimeLeftMs('2.5s')).toBe(2_500);
    expect(parseGoAwayTimeLeftMs('1m30s')).toBe(90_000);
    expect(parseGoAwayTimeLeftMs(4000)).toBe(4000);
    expect(parseGoAwayTimeLeftMs('invalid')).toBeUndefined();
    expect(parseGoAwayTimeLeftMs(undefined)).toBeUndefined();
  });

  it('schedules GoAway handoff ahead of close', () => {
    expect(nextGoAwayDelayMs(10_000, 2_000)).toBe(8_000);
    expect(nextGoAwayDelayMs(1_000, 2_000)).toBe(0);
    expect(nextGoAwayDelayMs(undefined)).toBe(0);
  });
});

describe('isRetryableTokenStatus', () => {
  it('marks transient statuses retryable and permanent auth/model statuses non-retryable', () => {
    for (const s of [408, 429, 500, 502, 503, 504]) {
      expect(isRetryableTokenStatus(s)).toBe(true);
    }
    for (const s of [400, 401, 403, 404]) {
      expect(isRetryableTokenStatus(s)).toBe(false);
    }
  });
});

describe('orderItemsWithAvoidHint', () => {
  it('starts after avoided id and wraps around', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(orderItemsWithAvoidHint(items, 'a', (x) => x.id).map((x) => x.id)).toEqual(['b', 'c', 'a']);
    expect(orderItemsWithAvoidHint(items, 'b', (x) => x.id).map((x) => x.id)).toEqual(['c', 'a', 'b']);
    expect(orderItemsWithAvoidHint(items, 'c', (x) => x.id).map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(orderItemsWithAvoidHint(items, 'missing', (x) => x.id).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('PcmRingBuffer', () => {
  it('preserves FIFO order and drops oldest chunks when full', () => {
    const buf = new PcmRingBuffer(5);
    buf.push(new Float32Array([1, 2]));
    buf.push(new Float32Array([3, 4]));
    buf.push(new Float32Array([5, 6])); // total 6 > 5 -> drops [1, 2]
    expect(buf.size).toBe(4);
    expect(buf.droppedSamples).toBe(2);
    const drained = buf.drain();
    expect(drained.map((c) => Array.from(c))).toEqual([[3, 4], [5, 6]]);
    expect(buf.size).toBe(0);
    expect(buf.drain()).toEqual([]);
  });

  it('clears buffered audio and dropped counter', () => {
    const buf = new PcmRingBuffer(4);
    buf.push(new Float32Array([1, 2, 3, 4, 5]));
    buf.clear();
    expect(buf.size).toBe(0);
    expect(buf.droppedSamples).toBe(0);
    expect(buf.drain()).toEqual([]);
  });
});
