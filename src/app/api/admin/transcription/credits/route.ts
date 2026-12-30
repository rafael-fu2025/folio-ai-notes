import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import { apiError } from '@/lib/api';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { maskKeyHint } from '@/lib/aiConfigMask';
import {
  getElevenLabsApiKeys,
  getFishApiKeys,
  getGeminiApiKeys,
  getTranscriptionConfig,
} from '@/lib/transcriptionConfig';
import {
  DEFAULT_FISH_TTS_MODEL,
  normalizeFishTtsModel,
  normalizeTtsProviderOrder,
} from '@/lib/backupTts';
import {
  aggregateElevenLabsCredits,
  aggregateFishCredits,
  parseNumericCredit,
  roundCredit,
  type ElevenLabsKeyQuota,
  type FishKeyCredit,
  type GeminiKeyHealth,
  type VoiceCreditsPayload,
} from '@/lib/voiceCredits';

export const dynamic = 'force-dynamic';

const PROBE_TIMEOUT_MS = 8_000;

async function fetchJson(
  url: string,
  headers: Record<string, string>
): Promise<{ ok: boolean; status: number; data: unknown; errText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return {
      ok: res.ok,
      status: res.status,
      data,
      errText: !res.ok ? text.replace(/\s+/g, ' ').trim().slice(0, 140) : '',
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, status: 504, data: null, errText: 'Timed out' };
    }
    return {
      ok: false,
      status: 502,
      data: null,
      errText: err instanceof Error ? err.message.slice(0, 140) : 'Network error',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function checkElevenLabsKey(apiKey: string): Promise<ElevenLabsKeyQuota> {
  const keyHint = maskKeyHint(apiKey) || '••••';
  const res = await fetchJson('https://api.elevenlabs.io/v1/user/subscription', {
    'xi-api-key': apiKey,
    Accept: 'application/json',
  });
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return {
      keyHint,
      ok: false,
      tier: '',
      used: 0,
      limit: 0,
      remaining: 0,
      resetAt: null,
      error:
        res.status === 401 || res.status === 403
          ? 'Invalid or unauthorized key'
          : res.status === 429
          ? 'Rate limited (429)'
          : `HTTP ${res.status}`,
    };
  }
  const body = res.data as Record<string, unknown>;
  const used = Math.max(0, Math.round(parseNumericCredit(body.character_count)));
  const limit = Math.max(0, Math.round(parseNumericCredit(body.character_limit)));
  const remaining = Math.max(0, limit - used);
  const resetUnix =
    typeof body.next_character_count_reset_unix === 'number' &&
    Number.isFinite(body.next_character_count_reset_unix)
      ? body.next_character_count_reset_unix * 1000
      : null;
  const tier = typeof body.tier === 'string' ? body.tier.trim() : '';
  return {
    keyHint,
    ok: true,
    tier,
    used,
    limit,
    remaining,
    resetAt: resetUnix,
  };
}

async function checkFishKey(apiKey: string): Promise<FishKeyCredit> {
  const keyHint = maskKeyHint(apiKey) || '••••';
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
  };
  const [pkgRes, creditRes] = await Promise.all([
    fetchJson('https://api.fish.audio/wallet/self/package', headers),
    fetchJson('https://api.fish.audio/wallet/self/api-credit?check_free_credit=true', headers),
  ]);

  if (!pkgRes.ok && !creditRes.ok) {
    const status = pkgRes.status || creditRes.status;
    return {
      keyHint,
      ok: false,
      packageBalance: 0,
      packageTotal: 0,
      packageTier: '',
      packageResetAt: null,
      availableCredit: 0,
      packageCredit: 0,
      totalCredit: 0,
      topUpTotal: 0,
      balanceStatus: '',
      hasFreeCredit: null,
      error:
        status === 401 || status === 403
          ? 'Invalid or unauthorized key'
          : status === 429
          ? 'Rate limited (429)'
          : `HTTP ${status}`,
    };
  }

  const pkgBody =
    pkgRes.ok && pkgRes.data && typeof pkgRes.data === 'object'
      ? (pkgRes.data as Record<string, unknown>)
      : null;
  const creditBody =
    creditRes.ok && creditRes.data && typeof creditRes.data === 'object'
      ? (creditRes.data as Record<string, unknown>)
      : null;

  const packageBalance = Math.max(
    0,
    Math.round(
      parseNumericCredit(pkgBody?.balance) + parseNumericCredit(pkgBody?.extra_balance)
    )
  );
  const packageTotal = Math.max(0, Math.round(parseNumericCredit(pkgBody?.total)));
  const packageTier = typeof pkgBody?.type === 'string' ? pkgBody.type.trim() : '';
  const finishedAtRaw = typeof pkgBody?.finished_at === 'string' ? pkgBody.finished_at : '';
  const finishedAtMs = finishedAtRaw ? Date.parse(finishedAtRaw) : NaN;
  const packageResetAt = Number.isFinite(finishedAtMs) ? finishedAtMs : null;

  const availableCredit = roundCredit(
    parseNumericCredit(creditBody?.available_credit ?? creditBody?.credit)
  );
  const packageCredit = roundCredit(parseNumericCredit(creditBody?.package_credit));
  const totalCredit = roundCredit(availableCredit + packageCredit);
  const topUpTotal = roundCredit(parseNumericCredit(creditBody?.cumulative_top_up));
  const balanceStatus =
    typeof creditBody?.balance_status === 'string' ? creditBody.balance_status.trim() : '';
  const hasFreeCredit =
    typeof creditBody?.has_free_credit === 'boolean' ? creditBody.has_free_credit : null;

  return {
    keyHint,
    ok: true,
    packageBalance,
    packageTotal,
    packageTier,
    packageResetAt,
    availableCredit,
    packageCredit,
    totalCredit,
    topUpTotal,
    balanceStatus,
    hasFreeCredit,
  };
}

async function checkGeminiKey(apiKey: string): Promise<GeminiKeyHealth> {
  const keyHint = maskKeyHint(apiKey) || '••••';
  const res = await fetchJson(
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
    {
      'x-goog-api-key': apiKey,
      Accept: 'application/json',
    }
  );
  if (res.ok) {
    return { keyHint, ok: true, status: res.status };
  }
  return {
    keyHint,
    ok: false,
    status: res.status || null,
    error:
      res.status === 401 || res.status === 403
        ? 'Invalid or unauthorized key'
        : res.status === 429
        ? 'Rate limited (429)'
        : `HTTP ${res.status}`,
  };
}

/**
 * GET /api/admin/transcription/credits
 * Query live remaining credits/quotas for ElevenLabs and Fish Audio across all
 * configured keys (summing totals & remaining), plus Gemini key health and
 * Folio-tracked 24h usage / 429 quota hits.
 */
export async function GET() {
  try {
    await requireAdminUser();
    await ensureDatabaseReady();

    const cfg = await getTranscriptionConfig();
    const geminiKeys = getGeminiApiKeys(cfg);
    const fishKeys = getFishApiKeys(cfg);
    const elevenKeys = getElevenLabsApiKeys(cfg);

    const [geminiChecks, fishChecks, elevenChecks, geminiUsageRes] = await Promise.all([
      Promise.all(geminiKeys.map(checkGeminiKey)),
      Promise.all(fishKeys.map(checkFishKey)),
      Promise.all(elevenKeys.map(checkElevenLabsKey)),
      getPool().query<{
        requests_24h: string;
        ok_24h: string;
        rate_limited_24h: string;
        timeout_24h: string;
        last_quota_error: string | null;
        last_quota_error_at: Date | null;
      }>(`
        SELECT COUNT(*)::text AS requests_24h,
               COUNT(*) FILTER (WHERE outcome = 'ok')::text AS ok_24h,
               COUNT(*) FILTER (WHERE http_status = 429)::text AS rate_limited_24h,
               COUNT(*) FILTER (WHERE outcome = 'timeout')::text AS timeout_24h,
               (ARRAY_AGG(error_summary ORDER BY created_at DESC) FILTER (WHERE http_status = 429 AND error_summary <> ''))[1] AS last_quota_error,
               MAX(created_at) FILTER (WHERE http_status = 429) AS last_quota_error_at
        FROM ai_request_logs
        WHERE created_at >= now() - interval '24 hours'
          AND provider IN ('gemini-tts', 'gemini-live')
      `),
    ]);

    const gRow = geminiUsageRes.rows[0];
    const geminiValid = geminiChecks.filter((k) => k.ok).length;

    const payload: VoiceCreditsPayload = {
      fetchedAt: Date.now(),
      providerOrder: normalizeTtsProviderOrder(cfg.ttsProviderOrder),
      gemini: {
        configured: geminiKeys.length > 0,
        totalKeys: geminiKeys.length,
        validKeys: geminiValid,
        errorKeys: geminiChecks.length - geminiValid,
        requests24h: Number(gRow?.requests_24h || 0),
        ok24h: Number(gRow?.ok_24h || 0),
        rateLimited24h: Number(gRow?.rate_limited_24h || 0),
        timeout24h: Number(gRow?.timeout_24h || 0),
        lastQuotaError: gRow?.last_quota_error || '',
        lastQuotaErrorAt: gRow?.last_quota_error_at
          ? new Date(gRow.last_quota_error_at).getTime()
          : null,
        keys: geminiChecks,
      },
      fish: aggregateFishCredits(
        fishChecks,
        normalizeFishTtsModel(cfg.fishModel) || DEFAULT_FISH_TTS_MODEL
      ),
      elevenlabs: aggregateElevenLabsCredits(elevenChecks),
    };

    return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return apiError(err);
  }
}
