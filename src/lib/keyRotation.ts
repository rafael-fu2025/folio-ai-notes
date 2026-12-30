import { createHash, randomInt as nodeRandomInt } from 'node:crypto';
import {
  DEFAULT_KEY_ROTATION_STRATEGY,
  KEY_ROTATION_OPTIONS,
  KEY_ROTATION_STRATEGIES,
  getKeyRotationOption,
  normalizeKeyRotationStrategy,
  type KeyRotationOption,
  type KeyRotationStrategy,
} from './keyRotationOptions';

export {
  DEFAULT_KEY_ROTATION_STRATEGY,
  KEY_ROTATION_OPTIONS,
  KEY_ROTATION_STRATEGIES,
  getKeyRotationOption,
  normalizeKeyRotationStrategy,
  type KeyRotationOption,
  type KeyRotationStrategy,
};

const DEFAULT_TRANSIENT_COOLDOWN_MS = 60_000;
const DEFAULT_EXHAUSTED_COOLDOWN_MS = 10 * 60_000;

interface KeyStats {
  uses: number;
  lastUsedAt: number;
  cooldownUntil: number;
}

interface PoolState {
  rrCursor: number;
  stickyKeyId: string | null;
  stats: Map<string, KeyStats>;
}

const pools = new Map<string, PoolState>();

function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function getPoolState(poolId: string): PoolState {
  let state = pools.get(poolId);
  if (!state) {
    state = { rrCursor: 0, stickyKeyId: null, stats: new Map() };
    pools.set(poolId, state);
  }
  return state;
}

function getKeyStats(pool: PoolState, keyId: string): KeyStats {
  let s = pool.stats.get(keyId);
  if (!s) {
    s = { uses: 0, lastUsedAt: 0, cooldownUntil: 0 };
    pool.stats.set(keyId, s);
  }
  return s;
}

function dedupeKeys(keys: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of keys) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function rotateFromIndex<T>(items: readonly T[], startIndex: number): T[] {
  if (items.length <= 1) return [...items];
  const idx = ((startIndex % items.length) + items.length) % items.length;
  return [...items.slice(idx), ...items.slice(0, idx)];
}

/**
 * Push keys currently in cooldown to the back of the list while preserving
 * relative order within healthy keys and within cooled-down keys.
 * Cooled-down keys are still kept at the end as a last-resort fallback so a
 * burst of transient errors never locks out the whole pool.
 */
function deprioritizeCooledDown(
  pool: PoolState,
  ordered: readonly string[],
  now: number
): string[] {
  const healthy: string[] = [];
  const cooled: Array<{ key: string; until: number; pos: number }> = [];
  for (let i = 0; i < ordered.length; i++) {
    const key = ordered[i];
    const s = pool.stats.get(hashKey(key));
    if (s && s.cooldownUntil > now) {
      cooled.push({ key, until: s.cooldownUntil, pos: i });
    } else {
      healthy.push(key);
    }
  }
  if (cooled.length === 0) return healthy;
  cooled.sort((a, b) => a.until - b.until || a.pos - b.pos);
  return [...healthy, ...cooled.map((c) => c.key)];
}

/**
 * Order a pool's candidate API keys according to the configured strategy.
 * Always returns every unique key so callers can still fail over across the
 * full pool if the chosen primary candidate errors.
 */
export function orderCandidateKeys(
  poolId: string,
  rawKeys: readonly string[],
  rawStrategy: KeyRotationStrategy | string | null | undefined,
  opts?: { now?: number; randomInt?: (max: number) => number }
): string[] {
  const keys = dedupeKeys(rawKeys);
  if (keys.length <= 1) return keys;

  const strategy = normalizeKeyRotationStrategy(rawStrategy);
  const now = opts?.now ?? Date.now();
  const pool = getPoolState(poolId);

  if (strategy === 'failover') {
    return keys;
  }

  if (strategy === 'sticky') {
    let base = keys;
    if (pool.stickyKeyId) {
      const stickyIdx = keys.findIndex((k) => hashKey(k) === pool.stickyKeyId);
      if (stickyIdx > 0) {
        base = rotateFromIndex(keys, stickyIdx);
      }
    }
    return deprioritizeCooledDown(pool, base, now);
  }

  if (strategy === 'round_robin') {
    const startIdx = pool.rrCursor % keys.length;
    pool.rrCursor = (pool.rrCursor + 1) % 1_000_000_000;
    const rotated = rotateFromIndex(keys, startIdx);
    return deprioritizeCooledDown(pool, rotated, now);
  }

  if (strategy === 'random') {
    const pickInt = opts?.randomInt ?? ((max: number) => nodeRandomInt(0, max));
    const startIdx = Math.max(0, Math.min(keys.length - 1, pickInt(keys.length)));
    const rotated = rotateFromIndex(keys, startIdx);
    return deprioritizeCooledDown(pool, rotated, now);
  }

  // 'least_used': healthy keys first sorted by (uses asc, lastUsedAt asc, original index asc),
  // followed by cooled-down keys sorted by soonest cooldown expiry.
  const ranked = keys.map((key, idx) => {
    const s = pool.stats.get(hashKey(key));
    const inCooldown = Boolean(s && s.cooldownUntil > now);
    return {
      key,
      idx,
      inCooldown,
      cooldownUntil: s?.cooldownUntil ?? 0,
      uses: s?.uses ?? 0,
      lastUsedAt: s?.lastUsedAt ?? 0,
    };
  });
  ranked.sort((a, b) => {
    if (a.inCooldown !== b.inCooldown) return a.inCooldown ? 1 : -1;
    if (a.inCooldown) return a.cooldownUntil - b.cooldownUntil || a.idx - b.idx;
    if (a.uses !== b.uses) return a.uses - b.uses;
    if (a.lastUsedAt !== b.lastUsedAt) return a.lastUsedAt - b.lastUsedAt;
    return a.idx - b.idx;
  });
  return ranked.map((r) => r.key);
}

/** Record that a key succeeded (updates sticky affinity, usage count, and clears cooldown). */
export function recordKeySuccess(poolId: string, key: string, now: number = Date.now()): void {
  const clean = (key || '').trim();
  if (!clean) return;
  const pool = getPoolState(poolId);
  const keyId = hashKey(clean);
  const stats = getKeyStats(pool, keyId);
  stats.uses += 1;
  stats.lastUsedAt = now;
  stats.cooldownUntil = 0;
  pool.stickyKeyId = keyId;
}

/** Record that a key failed / hit rate limit or credit exhaustion so it cools down temporarily. */
export function recordKeyFailure(
  poolId: string,
  key: string,
  opts?: { exhausted?: boolean; cooldownMs?: number; now?: number }
): void {
  const clean = (key || '').trim();
  if (!clean) return;
  const now = opts?.now ?? Date.now();
  const pool = getPoolState(poolId);
  const keyId = hashKey(clean);
  const stats = getKeyStats(pool, keyId);
  const duration =
    typeof opts?.cooldownMs === 'number' && opts.cooldownMs >= 0
      ? opts.cooldownMs
      : opts?.exhausted
      ? DEFAULT_EXHAUSTED_COOLDOWN_MS
      : DEFAULT_TRANSIENT_COOLDOWN_MS;
  stats.cooldownUntil = Math.max(stats.cooldownUntil, now + duration);
  if (pool.stickyKeyId === keyId) {
    pool.stickyKeyId = null;
  }
}

/** Reset in-memory key rotation state (for unit tests). */
export function resetKeyRotationStateForTests(): void {
  pools.clear();
}
