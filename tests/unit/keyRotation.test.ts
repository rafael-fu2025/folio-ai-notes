import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_KEY_ROTATION_STRATEGY,
  KEY_ROTATION_OPTIONS,
  normalizeKeyRotationStrategy,
  orderCandidateKeys,
  recordKeyFailure,
  recordKeySuccess,
  resetKeyRotationStateForTests,
} from '@/lib/keyRotation';

beforeEach(() => {
  resetKeyRotationStateForTests();
});

describe('keyRotation', () => {
  it('normalizes valid strategies and defaults unknown values to failover', () => {
    expect(normalizeKeyRotationStrategy('failover')).toBe('failover');
    expect(normalizeKeyRotationStrategy('sticky')).toBe('sticky');
    expect(normalizeKeyRotationStrategy('round_robin')).toBe('round_robin');
    expect(normalizeKeyRotationStrategy('random')).toBe('random');
    expect(normalizeKeyRotationStrategy('least_used')).toBe('least_used');
    expect(normalizeKeyRotationStrategy('ROUND_ROBIN')).toBe('round_robin');
    expect(normalizeKeyRotationStrategy('unknown')).toBe(DEFAULT_KEY_ROTATION_STRATEGY);
    expect(normalizeKeyRotationStrategy(undefined)).toBe(DEFAULT_KEY_ROTATION_STRATEGY);
    expect(KEY_ROTATION_OPTIONS.length).toBe(5);
  });

  it('keeps strict primary-first order in failover mode', () => {
    const keys = ['k1', 'k2', 'k3'];
    expect(orderCandidateKeys('p1', keys, 'failover')).toEqual(['k1', 'k2', 'k3']);
    recordKeySuccess('p1', 'k2');
    expect(orderCandidateKeys('p1', keys, 'failover')).toEqual(['k1', 'k2', 'k3']);
  });

  it('rotates starting key each call in round_robin mode while preserving all fallbacks', () => {
    const keys = ['k1', 'k2', 'k3'];
    expect(orderCandidateKeys('rr', keys, 'round_robin')).toEqual(['k1', 'k2', 'k3']);
    expect(orderCandidateKeys('rr', keys, 'round_robin')).toEqual(['k2', 'k3', 'k1']);
    expect(orderCandidateKeys('rr', keys, 'round_robin')).toEqual(['k3', 'k1', 'k2']);
    expect(orderCandidateKeys('rr', keys, 'round_robin')).toEqual(['k1', 'k2', 'k3']);
  });

  it('stays on the last working key in sticky mode and moves on after failure', () => {
    const keys = ['k1', 'k2', 'k3'];
    const t0 = 1_000_000;
    expect(orderCandidateKeys('st', keys, 'sticky', { now: t0 })).toEqual(['k1', 'k2', 'k3']);

    // k1 runs out of credits -> k2 succeeds and becomes sticky
    recordKeyFailure('st', 'k1', { exhausted: true, now: t0 });
    recordKeySuccess('st', 'k2', t0 + 10);

    // Subsequent calls start with k2, and k1 (cooling down) is pushed to the back
    expect(orderCandidateKeys('st', keys, 'sticky', { now: t0 + 20 })).toEqual(['k2', 'k3', 'k1']);

    // Even after k1 cooldown expires, sticky stays on k2 until k2 fails
    expect(orderCandidateKeys('st', keys, 'sticky', { now: t0 + 20 * 60_000 })).toEqual([
      'k2',
      'k3',
      'k1',
    ]);
  });

  it('picks a random start index in random mode and deprioritizes cooled keys', () => {
    const keys = ['k1', 'k2', 'k3'];
    const t0 = 2_000_000;
    expect(orderCandidateKeys('rnd', keys, 'random', { now: t0, randomInt: () => 2 })).toEqual([
      'k3',
      'k1',
      'k2',
    ]);

    recordKeyFailure('rnd', 'k3', { now: t0 });
    // Even if random picks k3, cooldown pushes it behind healthy keys
    expect(orderCandidateKeys('rnd', keys, 'random', { now: t0 + 1000, randomInt: () => 2 })).toEqual([
      'k1',
      'k2',
      'k3',
    ]);
  });

  it('prefers least-used healthy keys in least_used mode and recovers after cooldown', () => {
    const keys = ['k1', 'k2', 'k3'];
    const t0 = 3_000_000;
    recordKeySuccess('lu', 'k1', t0);
    recordKeySuccess('lu', 'k1', t0 + 1);
    recordKeySuccess('lu', 'k2', t0 + 2);
    // k3 has 0 uses, k2 has 1 use, k1 has 2 uses
    expect(orderCandidateKeys('lu', keys, 'least_used', { now: t0 + 10 })).toEqual([
      'k3',
      'k2',
      'k1',
    ]);

    // If k3 gets rate limited, it drops to the back during cooldown
    recordKeyFailure('lu', 'k3', { cooldownMs: 30_000, now: t0 + 20 });
    expect(orderCandidateKeys('lu', keys, 'least_used', { now: t0 + 25 })).toEqual([
      'k2',
      'k1',
      'k3',
    ]);

    // After cooldown expires, k3 (still 0 uses) returns to the front
    expect(orderCandidateKeys('lu', keys, 'least_used', { now: t0 + 40_000 })).toEqual([
      'k3',
      'k2',
      'k1',
    ]);
  });
});
