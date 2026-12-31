import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api';
import { requireAdminUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { maskKeyHint } from '@/lib/aiConfigMask';
import { safeFetchBuffer } from '@/lib/safeFetch';
import {
  getSerperEndpointOverride,
  getSerperKeys,
  getStoredWebSearchConfig,
} from '@/lib/webSearchConfig';
import {
  aggregateSerperCredits,
  parseSerperAccountPayload,
  type SerperKeyBalance,
  type WebSearchFeatureFilter,
  type WebSearchRange,
} from '@/lib/webSearchCredits';

export const dynamic = 'force-dynamic';

const SERPER_ACCOUNT_URL = 'https://google.serper.dev/account';
const ACCOUNT_TIMEOUT_MS = 6_000;
const MAX_ACCOUNT_BYTES = 64 * 1024;

function parseRange(raw: string | null): { range: WebSearchRange; intervalSql: string | null } {
  const v = String(raw || '30d').trim().toLowerCase();
  if (v === '24h') return { range: '24h', intervalSql: '24 hours' };
  if (v === '7d') return { range: '7d', intervalSql: '7 days' };
  if (v === 'all') return { range: 'all', intervalSql: null };
  return { range: '30d', intervalSql: '30 days' };
}

function parseFeatureFilter(raw: string | null): WebSearchFeatureFilter {
  const v = String(raw || 'all').trim().toLowerCase();
  if (v === 'web_search' || v === 'web_fetch') return v;
  return 'all';
}

function extractSerperError(text: string): string {
  try {
    const parsed = JSON.parse(text) as { message?: unknown; error?: unknown };
    const msg =
      typeof parsed.message === 'string'
        ? parsed.message
        : typeof parsed.error === 'string'
        ? parsed.error
        : '';
    return msg.trim().slice(0, 140);
  } catch {
    return '';
  }
}

function resolveAccountEndpoint(): { url: string; allowLocal: boolean } {
  const override = getSerperEndpointOverride();
  if (!override) return { url: SERPER_ACCOUNT_URL, allowLocal: false };
  try {
    const parsed = new URL(override.endpointUrl);
    parsed.pathname = parsed.pathname.replace(/\/search\/?$/i, '/account') || '/account';
    parsed.search = '';
    return { url: parsed.toString(), allowLocal: override.allowLocalEndpoint };
  } catch {
    return { url: SERPER_ACCOUNT_URL, allowLocal: false };
  }
}

async function fetchSerperKeyBalance(
  apiKey: string,
  index: number,
  endpoint: { url: string; allowLocal: boolean }
): Promise<SerperKeyBalance> {
  const keyHint = maskKeyHint(apiKey) || '••••';
  const role: 'primary' | 'backup' = index === 0 ? 'primary' : 'backup';
  const backupIndex = index > 0 ? index : undefined;

  try {
    const res = await safeFetchBuffer(endpoint.url, {
      method: 'GET',
      headers: {
        'X-API-KEY': apiKey,
        Accept: 'application/json',
      },
      allowLocal: endpoint.allowLocal,
      timeoutMs: ACCOUNT_TIMEOUT_MS,
      maxBytes: MAX_ACCOUNT_BYTES,
    });

    if (res.ok) {
      let json: unknown = null;
      try {
        json = JSON.parse(res.text);
      } catch {
        json = null;
      }
      const { balance, rateLimit } = parseSerperAccountPayload(json);
      return {
        keyHint,
        role,
        ...(backupIndex !== undefined ? { backupIndex } : {}),
        ok: true,
        balance,
        rateLimit,
        statusCode: res.status,
        exhausted: balance === 0,
        ...(balance === null
          ? { error: 'Serper did not include a credit balance in the account response.' }
          : {}),
      };
    }

    const detail = extractSerperError(res.text);
    const exhausted = res.status === 402 || /credit|quota|balance/i.test(detail);
    const error =
      res.status === 401 || res.status === 403
        ? detail || 'Key rejected by Serper (check key or credit balance).'
        : res.status === 404 || res.status === 405
        ? 'Serper balance endpoint unavailable for this key.'
        : res.status === 429
        ? 'Rate limited by Serper.'
        : detail || `Serper returned HTTP ${res.status}.`;

    return {
      keyHint,
      role,
      ...(backupIndex !== undefined ? { backupIndex } : {}),
      ok: false,
      balance: null,
      rateLimit: null,
      statusCode: res.status,
      exhausted,
      error,
    };
  } catch (err) {
    const isTimeout = err instanceof Error && /timed out/i.test(err.message);
    return {
      keyHint,
      role,
      ...(backupIndex !== undefined ? { backupIndex } : {}),
      ok: false,
      balance: null,
      rateLimit: null,
      statusCode: null,
      exhausted: false,
      error: isTimeout ? 'Timed out checking Serper balance.' : 'Could not reach Serper.',
    };
  }
}

/**
 * GET /api/admin/web-search/credits
 * Fetches live per-key Serper balances (summed across all configured keys)
 * alongside Folio-tracked web_search & web_fetch telemetry and paginated activity.
 */
export async function GET(req: Request) {
  try {
    await requireAdminUser();
    await ensureDatabaseReady();

    const { searchParams } = new URL(req.url);
    const { range, intervalSql } = parseRange(searchParams.get('range'));
    const featureFilter = parseFeatureFilter(searchParams.get('feature'));
    const skipBalance = searchParams.get('skipBalance') === '1';
    const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
    const page = Number.isFinite(rawPage) ? Math.min(10_000, Math.max(1, rawPage)) : 1;
    const rawPageSize = Number.parseInt(searchParams.get('pageSize') || '10', 10);
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(50, Math.max(5, rawPageSize)) : 10;
    const offset = (page - 1) * pageSize;

    const stored = await getStoredWebSearchConfig();
    const adminKeys = getSerperKeys(stored);
    const envKey = (process.env.SERPER_API_KEY || '').trim();
    const source: 'admin' | 'env' | 'none' =
      adminKeys.length > 0 ? 'admin' : envKey ? 'env' : 'none';
    const activeKeys = adminKeys.length > 0 ? adminKeys : envKey ? [envKey] : [];

    const endpoint = resolveAccountEndpoint();
    const pool = getPool();

    const rangeClause = intervalSql ? `AND l.created_at >= now() - interval '${intervalSql}'` : '';
    const featureClause =
      featureFilter === 'all'
        ? `l.feature IN ('web_search', 'web_fetch')`
        : `l.feature = '${featureFilter}'`;

    const [keyBalances, usageRes, searches24hRes, countRes, rowsRes] = await Promise.all([
      skipBalance
        ? Promise.resolve(null)
        : Promise.all(activeKeys.map((key, idx) => fetchSerperKeyBalance(key, idx, endpoint))),
      pool.query<{
        total_searches: string;
        ok_searches: string;
        failed_searches: string;
        avg_search_latency_ms: string | null;
        total_fetches: string;
        ok_fetches: string;
        failed_fetches: string;
        avg_fetch_latency_ms: string | null;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE l.feature = 'web_search')::text AS total_searches,
           COUNT(*) FILTER (WHERE l.feature = 'web_search' AND l.outcome = 'ok')::text AS ok_searches,
           COUNT(*) FILTER (WHERE l.feature = 'web_search' AND l.outcome <> 'ok')::text AS failed_searches,
           ROUND(AVG(l.latency_ms) FILTER (WHERE l.feature = 'web_search' AND l.latency_ms > 0))::text AS avg_search_latency_ms,
           COUNT(*) FILTER (WHERE l.feature = 'web_fetch')::text AS total_fetches,
           COUNT(*) FILTER (WHERE l.feature = 'web_fetch' AND l.outcome = 'ok')::text AS ok_fetches,
           COUNT(*) FILTER (WHERE l.feature = 'web_fetch' AND l.outcome <> 'ok')::text AS failed_fetches,
           ROUND(AVG(l.latency_ms) FILTER (WHERE l.feature = 'web_fetch' AND l.latency_ms > 0))::text AS avg_fetch_latency_ms
         FROM ai_request_logs l
         WHERE l.feature IN ('web_search', 'web_fetch')
         ${rangeClause}`
      ),
      pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM ai_request_logs
         WHERE feature = 'web_search'
           AND created_at >= now() - interval '24 hours'`
      ),
      pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM ai_request_logs l
         WHERE ${featureClause}
         ${rangeClause}`
      ),
      pool.query<{
        id: string;
        feature: 'web_search' | 'web_fetch';
        outcome: 'ok' | 'empty' | 'error' | 'timeout';
        http_status: number | null;
        latency_ms: number;
        error_summary: string;
        user_name: string | null;
        user_email: string | null;
        created_at: Date;
      }>(
        `SELECT
           l.id,
           l.feature,
           l.outcome,
           l.http_status,
           l.latency_ms,
           l.error_summary,
           u.name AS user_name,
           u.email AS user_email,
           l.created_at
         FROM ai_request_logs l
         LEFT JOIN users u ON u.id = l.user_id
         WHERE ${featureClause}
         ${rangeClause}
         ORDER BY l.created_at DESC
         LIMIT $1 OFFSET $2`,
        [pageSize, offset]
      ),
    ]);

    const u = usageRes.rows[0];
    const totalSearches = Number(u?.total_searches || 0);
    const okSearches = Number(u?.ok_searches || 0);
    const failedSearches = Number(u?.failed_searches || 0);
    const searchSuccessRate =
      totalSearches > 0 ? Math.round((okSearches / totalSearches) * 1000) / 10 : null;
    const totalFetches = Number(u?.total_fetches || 0);
    const okFetches = Number(u?.ok_fetches || 0);
    const failedFetches = Number(u?.failed_fetches || 0);

    const totalFiltered = Number(countRes.rows[0]?.total || 0);
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));

    return NextResponse.json(
      {
        fetchedAt: Date.now(),
        range,
        ...(keyBalances !== null
          ? { credits: aggregateSerperCredits(keyBalances, source, stored.keyStrategy) }
          : {}),
        usage: {
          totalSearches,
          okSearches,
          failedSearches,
          searchSuccessRate,
          avgSearchLatencyMs:
            u?.avg_search_latency_ms != null ? Number(u.avg_search_latency_ms) : null,
          searches24h: Number(searches24hRes.rows[0]?.cnt || 0),
          totalFetches,
          okFetches,
          failedFetches,
          avgFetchLatencyMs:
            u?.avg_fetch_latency_ms != null ? Number(u.avg_fetch_latency_ms) : null,
        },
        items: rowsRes.rows.map((r) => ({
          id: r.id,
          feature: r.feature === 'web_fetch' ? 'web_fetch' : 'web_search',
          outcome: r.outcome,
          httpStatus: r.http_status,
          latencyMs: Number(r.latency_ms || 0),
          errorSummary: r.error_summary || '',
          user: r.user_email ? { name: r.user_name || r.user_email, email: r.user_email } : null,
          createdAt: new Date(r.created_at).getTime(),
        })),
        total: totalFiltered,
        page,
        pageSize,
        totalPages,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return apiError(err);
  }
}
