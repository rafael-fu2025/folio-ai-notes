import { describe, expect, it } from 'vitest';
import { shouldDropQueuedStatus } from '@/lib/offlineQueue';

describe('shouldDropQueuedStatus', () => {
  it('drops permanent invalid/missing statuses', () => {
    for (const status of [400, 404, 413, 415, 422]) {
      expect(shouldDropQueuedStatus(status)).toBe(true);
    }
  });

  it('retains auth, timeout, conflict, rate-limit and server errors', () => {
    for (const status of [401, 403, 408, 409, 429, 500, 502, 503]) {
      expect(shouldDropQueuedStatus(status)).toBe(false);
    }
  });
});
