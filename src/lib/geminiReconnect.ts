/**
 * Pure, DOM-free reconnect helpers and audio ring buffer for Gemini Live
 * transcription. Keeping these separate from the React hook makes the retry
 * policy, close-code classification, and buffering logic directly unit-testable.
 */

export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 30_000;
export const RECONNECT_JITTER_RATIO = 0.25;
export const HEALTHY_UPTIME_RESET_MS = 15_000;
export const GEMINI_SETUP_TIMEOUT_MS = 10_000;
export const DEFAULT_PCM_BUFFER_SECONDS = 20;
export const TARGET_SAMPLE_RATE = 16_000;
export const ERROR_ESCALATION_ATTEMPTS = 5;

export type GeminiCloseCategory =
  | 'intentional'
  | 'goaway'
  | 'transient'
  | 'quota'
  | 'auth'
  | 'unknown';

export interface GeminiCloseDecision {
  retry: boolean;
  rotateKey: boolean;
  category: GeminiCloseCategory;
}

const QUOTA_REASON_RE = /429|quota|resource_exhausted|rate[\s_-]?limit/i;
const AUTH_REASON_RE = /401|403|unauth|api[\s_-]?key|permission|invalid.*token/i;

/**
 * Decide whether a WebSocket close event should trigger a reconnect and whether
 * the next token request should rotate away from the last used API key.
 */
export function classifyGeminiClose(params: {
  code?: number;
  reason?: string;
  intentional?: boolean;
}): GeminiCloseDecision {
  const { code, reason = '', intentional = false } = params;
  if (intentional) {
    return { retry: false, rotateKey: false, category: 'intentional' };
  }

  const trimmed = reason.trim();
  if (code === 1000 && /go[\s_-]?away/i.test(trimmed)) {
    return { retry: true, rotateKey: false, category: 'goaway' };
  }

  // App-defined close codes used by the client (browser only permits 1000 or 3000-4999).
  if (code === 4000) {
    return { retry: true, rotateKey: false, category: 'transient' };
  }
  if (code === 4001) {
    return { retry: true, rotateKey: true, category: 'quota' };
  }

  if (QUOTA_REASON_RE.test(trimmed)) {
    return { retry: true, rotateKey: true, category: 'quota' };
  }

  if (code === 1008 || AUTH_REASON_RE.test(trimmed)) {
    return { retry: true, rotateKey: true, category: 'auth' };
  }

  if (code === 1011 || code === 1013) {
    return { retry: true, rotateKey: true, category: 'transient' };
  }

  if (code === 1000 || code === 1001 || code === 1006 || code === 1012 || code === 1015) {
    return { retry: true, rotateKey: false, category: 'transient' };
  }

  return { retry: true, rotateKey: false, category: 'unknown' };
}

/**
 * Compute capped exponential backoff with symmetric jitter.
 * attempt=0 -> ~500ms, 1 -> ~1s, 2 -> ~2s, 3 -> ~4s, 4 -> ~8s, 5 -> ~16s, 6+ -> ~30s cap.
 */
export function computeReconnectDelay(
  attempt: number,
  options?: {
    baseMs?: number;
    maxMs?: number;
    jitterRatio?: number;
    random?: () => number;
  }
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const baseMs = options?.baseMs ?? RECONNECT_BASE_MS;
  const maxMs = options?.maxMs ?? RECONNECT_MAX_MS;
  const jitterRatio = options?.jitterRatio ?? RECONNECT_JITTER_RATIO;
  const random = options?.random ?? Math.random;

  const exp = Math.min(maxMs, baseMs * 2 ** safeAttempt);
  if (jitterRatio <= 0) return Math.round(exp);
  const spread = exp * jitterRatio;
  const jittered = exp + (random() * 2 - 1) * spread;
  return Math.max(0, Math.min(maxMs, Math.round(jittered)));
}

/** Only reset consecutive retry attempts after sustained healthy uptime. */
export function shouldResetAttempts(
  healthyUptimeMs: number,
  thresholdMs: number = HEALTHY_UPTIME_RESET_MS
): boolean {
  return healthyUptimeMs >= thresholdMs;
}

/** Parse Gemini `goAway.timeLeft` strings like `"10s"`, `"2.5s"`, `"1m30s"`. */
export function parseGoAwayTimeLeftMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw);
  }
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  const match = s.match(/^(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i);
  if (!match || (!match[1] && !match[2])) return undefined;
  const mins = match[1] ? Number(match[1]) : 0;
  const secs = match[2] ? Number(match[2]) : 0;
  const total = Math.round((mins * 60 + secs) * 1000);
  return Number.isFinite(total) && total >= 0 ? total : undefined;
}

/**
 * Delay before opening a replacement socket after a GoAway signal.
 * Aims to hand off slightly before the server closes the old connection.
 */
export function nextGoAwayDelayMs(timeLeftMs?: number, leadMs = 2000): number {
  if (typeof timeLeftMs !== 'number' || !Number.isFinite(timeLeftMs)) return 0;
  return Math.max(0, Math.round(timeLeftMs - leadMs));
}

/** Whether an HTTP status from `/api/transcribe/gemini-token` is transient/retryable. */
export function isRetryableTokenStatus(status: number): boolean {
  if (status === 408 || status === 429) return true;
  if (status >= 500 && status <= 599) return true;
  return false;
}

/**
 * Parse a `Retry-After` header (integer seconds) into milliseconds, clamped to
 * 1s..60s. Returns null when absent or unparseable.
 */
export function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(60_000, Math.max(1_000, Math.round(seconds * 1000)));
}

/**
 * Rotate candidate items so iteration starts immediately after `avoidId`
 * (wrapping around). Unknown or missing hints preserve the original order.
 */
export function orderItemsWithAvoidHint<T>(
  items: readonly T[],
  avoidId: string | null | undefined,
  getId: (item: T) => string
): T[] {
  if (items.length <= 1 || !avoidId) return [...items];
  const idx = items.findIndex((item) => getId(item) === avoidId);
  if (idx < 0) return [...items];
  const next = (idx + 1) % items.length;
  return [...items.slice(next), ...items.slice(0, next)];
}

/**
 * Fixed-capacity FIFO buffer of resampled 16 kHz PCM chunks captured while the
 * WebSocket is connecting or reconnecting. Drops the oldest chunks on overflow
 * so the most recent speech is preserved when the socket comes back up.
 */
export class PcmRingBuffer {
  private chunks: Float32Array[] = [];
  private sampleCount = 0;
  private droppedSampleCount = 0;
  readonly maxSamples: number;

  constructor(maxSamples: number = TARGET_SAMPLE_RATE * DEFAULT_PCM_BUFFER_SECONDS) {
    this.maxSamples = Math.max(1, Math.floor(maxSamples));
  }

  get size(): number {
    return this.sampleCount;
  }

  get droppedSamples(): number {
    return this.droppedSampleCount;
  }

  push(chunk: Float32Array): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.sampleCount += chunk.length;
    while (this.sampleCount > this.maxSamples && this.chunks.length > 0) {
      const dropped = this.chunks.shift();
      const len = dropped?.length ?? 0;
      this.sampleCount -= len;
      this.droppedSampleCount += len;
    }
  }

  drain(): Float32Array[] {
    const out = this.chunks;
    this.chunks = [];
    this.sampleCount = 0;
    return out;
  }

  clear(): void {
    this.chunks = [];
    this.sampleCount = 0;
    this.droppedSampleCount = 0;
  }
}
