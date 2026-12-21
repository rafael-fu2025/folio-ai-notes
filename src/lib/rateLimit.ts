import { TooManyRequestsError, getRequestIp } from './api';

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
 * NOTE: this is per-process; multi-instance deployments should replace it with a shared store.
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
