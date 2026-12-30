/**
 * Pure aggregation & parsing helpers for live Serper.dev credit balances,
 * key-pool health, and Folio-tracked web search / page reader activity.
 * Supports multi-key pools by summing remaining credits and rate limits across
 * all valid keys configured in Admin Console → Web Search.
 */

import {
  DEFAULT_KEY_ROTATION_STRATEGY,
  normalizeKeyRotationStrategy,
  type KeyRotationStrategy,
} from './keyRotationOptions';

export type WebSearchRange = '24h' | '7d' | '30d' | 'all';
export type WebSearchFeatureFilter = 'all' | 'web_search' | 'web_fetch';

export interface SerperKeyBalance {
  keyHint: string;
  role: 'primary' | 'backup';
  backupIndex?: number;
  ok: boolean;
  /** Live remaining search credits from Serper /account, or null if unavailable. */
  balance: number | null;
  /** Queries-per-second rate limit from Serper /account, or null if unavailable. */
  rateLimit: number | null;
  statusCode: number | null;
  exhausted: boolean;
  error?: string;
}

export interface SerperCreditsSummary {
  configured: boolean;
  source: 'admin' | 'env' | 'none';
  keyStrategy: KeyRotationStrategy;
  totalKeys: number;
  validKeys: number;
  errorKeys: number;
  exhaustedKeys: number;
  /** Number of keys whose live credit balance was returned by Serper. */
  balanceReportingKeys: number;
  /** Combined remaining credits across all keys reporting a balance (null if none reported). */
  totalRemainingCredits: number | null;
  /** Combined QPS rate limit across all keys reporting rateLimit (null if none reported). */
  totalRateLimit: number | null;
  keys: SerperKeyBalance[];
}

export interface WebSearchUsageStats {
  totalSearches: number;
  okSearches: number;
  failedSearches: number;
  searchSuccessRate: number | null;
  avgSearchLatencyMs: number | null;
  searches24h: number;
  totalFetches: number;
  okFetches: number;
  failedFetches: number;
  avgFetchLatencyMs: number | null;
}

export interface WebSearchActivityItem {
  id: string;
  feature: 'web_search' | 'web_fetch';
  outcome: 'ok' | 'empty' | 'error' | 'timeout';
  httpStatus: number | null;
  latencyMs: number;
  errorSummary: string;
  user: { name: string; email: string } | null;
  createdAt: number;
}

export interface WebSearchCreditsPayload {
  fetchedAt: number;
  range: WebSearchRange;
  credits: SerperCreditsSummary;
  usage: WebSearchUsageStats;
  items: WebSearchActivityItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

function parseOptionalNonNegInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  return null;
}

/**
 * Parse Serper's `GET https://google.serper.dev/account` JSON payload
 * (canonical shape: `{ "balance": 2498, "rateLimit": 5 }`), with defensive
 * fallbacks for alternate credit field names.
 */
export function parseSerperAccountPayload(payload: unknown): {
  balance: number | null;
  rateLimit: number | null;
} {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { balance: null, rateLimit: null };
  }
  const raw = payload as Record<string, unknown>;
  const nested =
    raw.account && typeof raw.account === 'object' && !Array.isArray(raw.account)
      ? (raw.account as Record<string, unknown>)
      : raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
      ? (raw.data as Record<string, unknown>)
      : null;

  const pick = (keys: string[]): number | null => {
    for (const source of nested ? [raw, nested] : [raw]) {
      for (const k of keys) {
        const parsed = parseOptionalNonNegInt(source[k]);
        if (parsed !== null) return parsed;
      }
    }
    return null;
  };

  return {
    balance: pick(['balance', 'credits', 'creditsRemaining', 'remainingCredits', 'remaining']),
    rateLimit: pick(['rateLimit', 'rate_limit', 'qps']),
  };
}

/** Sum credit balances, QPS limits, and key health across a multi-key Serper pool. */
export function aggregateSerperCredits(
  keys: SerperKeyBalance[],
  source: 'admin' | 'env' | 'none',
  keyStrategy: KeyRotationStrategy = DEFAULT_KEY_ROTATION_STRATEGY
): SerperCreditsSummary {
  let validKeys = 0;
  let errorKeys = 0;
  let exhaustedKeys = 0;
  let balanceReportingKeys = 0;
  let balanceSum = 0;
  let rateLimitReportingKeys = 0;
  let rateLimitSum = 0;

  for (const k of keys) {
    if (k.ok) {
      validKeys += 1;
      if (k.balance !== null) {
        balanceReportingKeys += 1;
        balanceSum += Math.max(0, Math.round(k.balance));
      }
      if (k.rateLimit !== null) {
        rateLimitReportingKeys += 1;
        rateLimitSum += Math.max(0, Math.round(k.rateLimit));
      }
    } else {
      errorKeys += 1;
    }
    if (k.exhausted || (k.ok && k.balance === 0)) {
      exhaustedKeys += 1;
    }
  }

  return {
    configured: keys.length > 0,
    source,
    keyStrategy: normalizeKeyRotationStrategy(keyStrategy),
    totalKeys: keys.length,
    validKeys,
    errorKeys,
    exhaustedKeys,
    balanceReportingKeys,
    totalRemainingCredits: balanceReportingKeys > 0 ? balanceSum : null,
    totalRateLimit: rateLimitReportingKeys > 0 ? rateLimitSum : null,
    keys,
  };
}
