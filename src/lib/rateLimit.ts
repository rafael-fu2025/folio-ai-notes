import { TooManyRequestsError, getRequestIp } from './api';
import { ensureDatabaseReady, getPool } from './db';

export interface RateLimitConfig {
  /** Maximum requests allowed within the window. */
  max: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

interface Bucket {
  timestamps: number[];
  windowMs: number;
}

const buckets = new Map<string, Bucket>();
let lastSweep = 0;
const MAX_BUCKETS = 10_000;

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

function sweep(now: number): void {
  lastSweep = now;
  for (const [key, bucket] of Array.from(buckets.entries())) {
    const cutoff = now - bucket.windowMs;
    if (!bucket.timestamps.length || bucket.timestamps[bucket.timestamps.length - 1] <= cutoff) {
      buckets.delete(key);
    }
  }
}

/**
 * In-memory sliding-window rate limiter.
 * NOTE: this is per-process; multi-instance deployments should use
 * `enforceRateLimitAsync` (shared PostgreSQL store) instead.
 */
export function consumeRateLimit(key: string, config: RateLimitConfig, now = Date.now()): RateLimitResult {
  const cutoff = now - config.windowMs;
  let bucket = buckets.get(key);
  if (!bucket) {
    if (buckets.size >= MAX_BUCKETS) sweep(now);
    bucket = { timestamps: [], windowMs: config.windowMs };
    buckets.set(key, bucket);
  }
  bucket.windowMs = config.windowMs;
  bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

  if (bucket.timestamps.length >= config.max) {
    const oldest = bucket.timestamps[0];
    const retryAfterMs = Math.max(1, oldest + config.windowMs - now);
    return { allowed: false, remaining: 0, retryAfterMs };
  }

  bucket.timestamps.push(now);
  if (now - lastSweep > 60_000) sweep(now);
  return {
    allowed: true,
    remaining: Math.max(0, config.max - bucket.timestamps.length),
    retryAfterMs: 0,
  };
}

export function enforceRateLimitKey(key: string, config: RateLimitConfig, now = Date.now()): void {
  const result = consumeRateLimit(key, config, now);
  if (!result.allowed) {
    throw new TooManyRequestsError('Too many requests. Please try again later.', Math.ceil(result.retryAfterMs / 1000));
  }
}

export function enforceRateLimit(req: Request, scope: string, config: RateLimitConfig, now = Date.now()): void {
  enforceRateLimitKey(`${scope}:${getRequestIp(req)}`, config, now);
}

export function resetRateLimitStore(): void {
  buckets.clear();
  lastSweep = 0;
}

/**
 * Whether shared (PostgreSQL) rate limiting is enabled. Defaults to true when a
 * database is configured so multi-instance deployments share limits; set
 * FOLIO_RATE_LIMIT_STORE=memory to force the per-process store (e.g. tests or
 * single-process setups that prefer zero DB round trips).
 */
export function isSharedRateLimitEnabled(): boolean {
  const mode = (process.env.FOLIO_RATE_LIMIT_STORE || '').trim().toLowerCase();
  if (mode === 'memory' || mode === 'local') return false;
  if (mode === 'postgres' || mode === 'db' || mode === 'shared') return true;
  return Boolean((process.env.DATABASE_URL || '').trim());
}

interface SharedBucketRow {
  hits: number;
  reset_at: Date | string;
}

let lastSharedSweep = 0;

/** Best-effort cleanup of long-expired buckets (at most once every 5 minutes per process). */
async function maybeSweepSharedBuckets(pool: ReturnType<typeof getPool>): Promise<void> {
  const nowMs = Date.now();
  if (nowMs - lastSharedSweep < 5 * 60_000) return;
  lastSharedSweep = nowMs;
  try {
    await pool.query(
      `DELETE FROM rate_limit_buckets WHERE reset_at < now() - interval '1 hour'`
    );
  } catch {
    // cleanup is best-effort
  }
}

/**
 * Atomic fixed-window counter in PostgreSQL. A single INSERT ... ON CONFLICT
 * statement both advances the counter and returns the authoritative state, so
 * concurrent instances cannot race past the limit.
 */
export async function consumeRateLimitShared(
  key: string,
  config: RateLimitConfig,
  now = Date.now()
): Promise<RateLimitResult> {
  const windowMs = Math.max(1, Math.floor(config.windowMs));
  const resetAt = new Date(now + windowMs);
  await ensureDatabaseReady();
  const pool = getPool();
  const res = await pool.query<SharedBucketRow>(
    `INSERT INTO rate_limit_buckets (key, hits, reset_at)
     VALUES ($1, 1, $2)
     ON CONFLICT (key) DO UPDATE SET
       hits = CASE
         WHEN rate_limit_buckets.reset_at <= now() THEN 1
         ELSE rate_limit_buckets.hits + 1
       END,
       reset_at = CASE
         WHEN rate_limit_buckets.reset_at <= now() THEN EXCLUDED.reset_at
         ELSE rate_limit_buckets.reset_at
       END
     RETURNING hits, reset_at`,
    [key, resetAt]
  );
  void maybeSweepSharedBuckets(pool);
  const row = res.rows[0];
  const hits = Number(row?.hits ?? 0);
  const resetMs = row?.reset_at ? new Date(row.reset_at).getTime() : now + windowMs;
  if (hits > config.max) {
    return { allowed: false, remaining: 0, retryAfterMs: Math.max(1, resetMs - now) };
  }
  return {
    allowed: true,
    remaining: Math.max(0, config.max - hits),
    retryAfterMs: 0,
  };
}

/**
 * Async rate limit enforcement. Uses the shared PostgreSQL store when enabled
 * and falls back to the in-memory store if the database is unavailable (so a
 * transient DB blip never takes down authentication or AI endpoints).
 */
export async function enforceRateLimitKeyAsync(
  key: string,
  config: RateLimitConfig,
  now = Date.now()
): Promise<void> {
  let result: RateLimitResult;
  if (isSharedRateLimitEnabled()) {
    try {
      result = await consumeRateLimitShared(key, config, now);
    } catch (err) {
      console.warn(
        '[rateLimit] shared store unavailable; falling back to in-memory:',
        err instanceof Error ? err.message : err
      );
      result = consumeRateLimit(key, config, now);
    }
  } else {
    result = consumeRateLimit(key, config, now);
  }
  if (!result.allowed) {
    throw new TooManyRequestsError(
      'Too many requests. Please try again later.',
      Math.ceil(result.retryAfterMs / 1000)
    );
  }
}

export async function enforceRateLimitAsync(
  req: Request,
  scope: string,
  config: RateLimitConfig,
  now = Date.now()
): Promise<void> {
  await enforceRateLimitKeyAsync(`${scope}:${getRequestIp(req)}`, config, now);
}

/**
 * Enforce both per-IP and per-user rate limits (F-05 defense-in-depth).
 * Ensures an authenticated user cannot bypass AI/TTS/import limits by rotating
 * network addresses or proxy headers.
 */
export async function enforceUserAndIpRateLimitAsync(
  req: Request,
  userId: string,
  scope: string,
  config: RateLimitConfig,
  now = Date.now()
): Promise<void> {
  await enforceRateLimitKeyAsync(`${scope}:user:${userId}`, config, now);
  await enforceRateLimitKeyAsync(`${scope}:${getRequestIp(req)}`, config, now);
}
