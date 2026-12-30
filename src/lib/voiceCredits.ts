/**
 * Pure aggregation & parsing helpers for live TTS provider credits/quotas
 * (ElevenLabs, Fish Audio, and Google Gemini key health + Folio-tracked usage).
 * Supports multi-key pools by summing total limits and remaining balances across
 * all valid keys configured for each provider.
 */

export interface ElevenLabsKeyQuota {
  keyHint: string;
  ok: boolean;
  tier: string;
  used: number;
  limit: number;
  remaining: number;
  resetAt: number | null;
  error?: string;
}

export interface ElevenLabsCreditsSummary {
  configured: boolean;
  totalKeys: number;
  validKeys: number;
  errorKeys: number;
  totalLimit: number;
  totalUsed: number;
  totalRemaining: number;
  earliestResetAt: number | null;
  keys: ElevenLabsKeyQuota[];
}

export interface FishKeyCredit {
  keyHint: string;
  ok: boolean;
  /** Package/plan credits remaining (balance + extra_balance from /wallet/self/package). */
  packageBalance: number;
  /** Total monthly package credit allowance (total from /wallet/self/package). */
  packageTotal: number;
  /** Plan tier (free, plus, pro, etc.). */
  packageTier: string;
  /** Package refresh timestamp in ms (finished_at from /wallet/self/package). */
  packageResetAt: number | null;
  /** Pay-as-you-go API credit balance from /wallet/self/api-credit. */
  availableCredit: number;
  packageCredit: number;
  totalCredit: number;
  topUpTotal: number;
  balanceStatus: string;
  hasFreeCredit: boolean | null;
  error?: string;
}

export interface FishCreditsSummary {
  configured: boolean;
  activeModel: string;
  totalKeys: number;
  validKeys: number;
  errorKeys: number;
  /** Combined remaining package credits across all valid keys. */
  totalPackageBalance: number;
  /** Combined total package credit limit across all valid keys. */
  totalPackageLimit: number;
  /** Earliest upcoming package refresh timestamp across all valid keys. */
  earliestResetAt: number | null;
  /** Combined pay-as-you-go API wallet credits across all valid keys. */
  totalAvailableCredit: number;
  totalPackageCredit: number;
  totalRemaining: number;
  totalTopUp: number;
  keys: FishKeyCredit[];
}

export interface GeminiKeyHealth {
  keyHint: string;
  ok: boolean;
  status: number | null;
  error?: string;
}

export interface GeminiCreditsSummary {
  configured: boolean;
  totalKeys: number;
  validKeys: number;
  errorKeys: number;
  requests24h: number;
  ok24h: number;
  rateLimited24h: number;
  timeout24h: number;
  lastQuotaError: string;
  lastQuotaErrorAt: number | null;
  keys: GeminiKeyHealth[];
}

import type { TtsProviderId } from '@/lib/backupTts';

export interface VoiceCreditsPayload {
  fetchedAt: number;
  providerOrder: TtsProviderId[];
  gemini: GeminiCreditsSummary;
  fish: FishCreditsSummary;
  elevenlabs: ElevenLabsCreditsSummary;
}

export function parseNumericCredit(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return 0;
}

export function roundCredit(value: number): number {
  return Math.round(value * 100) / 100;
}

export function aggregateElevenLabsCredits(keys: ElevenLabsKeyQuota[]): ElevenLabsCreditsSummary {
  let validKeys = 0;
  let errorKeys = 0;
  let totalLimit = 0;
  let totalUsed = 0;
  let totalRemaining = 0;
  let earliestResetAt: number | null = null;

  for (const k of keys) {
    if (k.ok) {
      validKeys += 1;
      totalLimit += Math.max(0, Math.round(k.limit));
      totalUsed += Math.max(0, Math.round(k.used));
      totalRemaining += Math.max(0, Math.round(k.remaining));
      if (k.resetAt && (earliestResetAt === null || k.resetAt < earliestResetAt)) {
        earliestResetAt = k.resetAt;
      }
    } else {
      errorKeys += 1;
    }
  }

  return {
    configured: keys.length > 0,
    totalKeys: keys.length,
    validKeys,
    errorKeys,
    totalLimit,
    totalUsed,
    totalRemaining,
    earliestResetAt,
    keys,
  };
}

export function aggregateFishCredits(
  keys: FishKeyCredit[],
  activeModel: string
): FishCreditsSummary {
  let validKeys = 0;
  let errorKeys = 0;
  let totalPackageBalance = 0;
  let totalPackageLimit = 0;
  let earliestResetAt: number | null = null;
  let totalAvailableCredit = 0;
  let totalPackageCredit = 0;
  let totalRemaining = 0;
  let totalTopUp = 0;

  for (const k of keys) {
    if (k.ok) {
      validKeys += 1;
      totalPackageBalance += Math.max(0, Math.round(k.packageBalance));
      totalPackageLimit += Math.max(0, Math.round(k.packageTotal));
      if (k.packageResetAt && (earliestResetAt === null || k.packageResetAt < earliestResetAt)) {
        earliestResetAt = k.packageResetAt;
      }
      totalAvailableCredit += k.availableCredit;
      totalPackageCredit += k.packageCredit;
      totalRemaining += k.totalCredit;
      totalTopUp += k.topUpTotal;
    } else {
      errorKeys += 1;
    }
  }

  return {
    configured: keys.length > 0,
    activeModel,
    totalKeys: keys.length,
    validKeys,
    errorKeys,
    totalPackageBalance,
    totalPackageLimit,
    earliestResetAt,
    totalAvailableCredit: roundCredit(totalAvailableCredit),
    totalPackageCredit: roundCredit(totalPackageCredit),
    totalRemaining: roundCredit(totalRemaining),
    totalTopUp: roundCredit(totalTopUp),
    keys,
  };
}
