import { NextResponse } from 'next/server';
import { apiError, parseIntParam } from '@/lib/api';
import { requireAdminUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getAvailableModelOptions } from '@/lib/modelOptions';
import {
  computeModelHealthStatus,
  formatServiceModelLabel,
  ModelHealthStatus,
  SERVICE_API_FEATURES,
  ServiceApiFeature,
} from '@/lib/ai/telemetry';
import { normalizeDisabledServices } from '@/lib/services';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { getTranscriptionConfig, maskTranscriptionConfig } from '@/lib/transcriptionConfig';
import { getStoredWebSearchConfig, maskWebSearchConfig } from '@/lib/webSearchConfig';

export const dynamic = 'force-dynamic';

const WINDOW_HOURS: Record<string, { hours: number; label: string }> = {
  '24h': { hours: 24, label: 'last 24 hours' },
  '7d': { hours: 24 * 7, label: 'last 7 days' },
  '30d': { hours: 24 * 30, label: 'last 30 days' },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, '!$&');
}

export async function GET(req: Request) {
  try {
    await requireAdminUser();
    await ensureDatabaseReady();

    const { searchParams } = new URL(req.url);
    const windowKey = searchParams.get('window') || '24h';
    const windowSpec = WINDOW_HOURS[windowKey] || WINDOW_HOURS['24h'];
    const since = new Date(Date.now() - windowSpec.hours * 3600_000);

    const filterModel = (searchParams.get('model') || '').trim();
    const filterServiceRaw = (searchParams.get('service') || 'all').trim();
    const filterService =
      filterServiceRaw === 'llm' ||
      filterServiceRaw === 'tts' ||
      filterServiceRaw === 'web_search' ||
      filterServiceRaw === 'web_fetch' ||
      filterServiceRaw === 'transcription'
        ? filterServiceRaw
        : 'all';
    const filterUserRaw = (searchParams.get('userId') || '').trim();
    const filterUserId = UUID_RE.test(filterUserRaw) ? filterUserRaw : '';
    const filterOutcomeRaw = (searchParams.get('outcome') || 'all').trim();
    const filterOutcome =
      filterOutcomeRaw === 'ok' ||
      filterOutcomeRaw === 'empty' ||
      filterOutcomeRaw === 'error' ||
      filterOutcomeRaw === 'timeout'
        ? filterOutcomeRaw
        : 'all';

    const recentPageSize = Math.min(
      100,
      Math.max(
        1,
        parseIntParam(searchParams.get('recentPageSize') ?? searchParams.get('limit'), {
          name: 'recentPageSize',
          min: 1,
          defaultValue: 25,
        })
      )
    );
    const recentPage = parseIntParam(searchParams.get('recentPage'), {
      name: 'recentPage',
      min: 1,
      defaultValue: 1,
    });
    const recentOffset = (recentPage - 1) * recentPageSize;

    const userPageSize = Math.min(
      100,
      Math.max(
        1,
        parseIntParam(searchParams.get('userPageSize'), {
          name: 'userPageSize',
          min: 1,
          defaultValue: 10,
        })
      )
    );
    const userPage = parseIntParam(searchParams.get('userPage'), {
      name: 'userPage',
      min: 1,
      defaultValue: 1,
    });
    const userOffset = (userPage - 1) * userPageSize;
    const userQuery = (searchParams.get('userQuery') || '').trim().slice(0, 120);

    const pool = getPool();
    const [aiConfig, transcriptionCfg, webSearchCfg] = await Promise.all([
      getAiConfigFromDb(),
      getTranscriptionConfig().catch(() => null),
      getStoredWebSearchConfig().catch(() => null),
    ]);
    const configuredModels = getAvailableModelOptions(aiConfig);
    const activeDefaultId = (aiConfig.model || '').trim();
    const maskedTranscription = transcriptionCfg ? maskTranscriptionConfig(transcriptionCfg) : null;
    const maskedWebSearch = webSearchCfg ? maskWebSearchConfig(webSearchCfg) : null;
    const serviceFeatureList = [...SERVICE_API_FEATURES];

    // Recent requests filter clause (shared by count + page query)
    const recentConditions = ['l.created_at >= $1'];
    const recentFilterParams: unknown[] = [since.toISOString()];
    const addRecentParam = (v: unknown) => {
      recentFilterParams.push(v);
      return `$${recentFilterParams.length}`;
    };
    if (filterModel) recentConditions.push(`l.model_id = ${addRecentParam(filterModel)}`);
    if (filterService === 'llm') {
      recentConditions.push(`NOT (l.feature = ANY(${addRecentParam(serviceFeatureList)}::text[]))`);
    } else if (filterService !== 'all') {
      recentConditions.push(`l.feature = ${addRecentParam(filterService)}`);
    }
    if (filterUserId) recentConditions.push(`l.user_id = ${addRecentParam(filterUserId)}`);
    if (filterOutcome !== 'all') recentConditions.push(`l.outcome = ${addRecentParam(filterOutcome)}`);
    const recentWhere = recentConditions.join(' AND ');

    const recentPageParams = [...recentFilterParams, recentPageSize, recentOffset];
    const recentLimitIdx = recentFilterParams.length + 1;
    const recentOffsetIdx = recentFilterParams.length + 2;

    // Users leaderboard filter clause
    const userParams: unknown[] = [since.toISOString()];
    let userWhereSql = '';
    if (userQuery) {
      userParams.push(`%${escapeLike(userQuery)}%`);
      userWhereSql = `WHERE (u.name ILIKE $${userParams.length} ESCAPE '!' OR u.email ILIKE $${userParams.length} ESCAPE '!')`;
    }
    userParams.push(userPageSize, userOffset);
    const userLimitIdx = userParams.length - 1;
    const userOffsetIdx = userParams.length;

    const [summaryRes, servicesRes, modelsRes, usersRes, warningsRes, recentCountRes, recentRes] = await Promise.all([
      pool.query<{
        total_requests: string;
        llm_requests: string;
        service_requests: string;
        ok_count: string;
        empty_count: string;
        error_count: string;
        timeout_count: string;
        avg_latency_ms: string | null;
        p95_latency_ms: string | null;
      }>(
        `SELECT COUNT(*)::text AS total_requests,
                COUNT(*) FILTER (WHERE NOT (feature = ANY($2::text[])))::text AS llm_requests,
                COUNT(*) FILTER (WHERE feature = ANY($2::text[]))::text AS service_requests,
                COUNT(*) FILTER (WHERE outcome = 'ok')::text AS ok_count,
                COUNT(*) FILTER (WHERE outcome = 'empty')::text AS empty_count,
                COUNT(*) FILTER (WHERE outcome = 'error')::text AS error_count,
                COUNT(*) FILTER (WHERE outcome = 'timeout')::text AS timeout_count,
                ROUND(AVG(latency_ms))::text AS avg_latency_ms,
                ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms))::text AS p95_latency_ms
         FROM ai_request_logs
         WHERE created_at >= $1`,
        [since.toISOString(), serviceFeatureList]
      ),
      pool.query<{
        feature: ServiceApiFeature;
        total_requests: string;
        ok_count: string;
        empty_count: string;
        error_count: string;
        timeout_count: string;
        avg_latency_ms: string | null;
        p95_latency_ms: string | null;
        last_request_at: Date | null;
        last_error: string | null;
        last_error_at: Date | null;
        last_model_id: string | null;
      }>(
        `SELECT feature,
                COUNT(*)::text AS total_requests,
                COUNT(*) FILTER (WHERE outcome = 'ok')::text AS ok_count,
                COUNT(*) FILTER (WHERE outcome = 'empty')::text AS empty_count,
                COUNT(*) FILTER (WHERE outcome = 'error')::text AS error_count,
                COUNT(*) FILTER (WHERE outcome = 'timeout')::text AS timeout_count,
                ROUND(AVG(latency_ms))::text AS avg_latency_ms,
                ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms))::text AS p95_latency_ms,
                MAX(created_at) AS last_request_at,
                (ARRAY_AGG(error_summary ORDER BY created_at DESC) FILTER (WHERE outcome <> 'ok' AND error_summary <> ''))[1] AS last_error,
                MAX(created_at) FILTER (WHERE outcome <> 'ok') AS last_error_at,
                (ARRAY_AGG(model_id ORDER BY created_at DESC))[1] AS last_model_id
         FROM ai_request_logs
         WHERE created_at >= $1 AND feature = ANY($2::text[])
         GROUP BY feature`,
        [since.toISOString(), serviceFeatureList]
      ),
      pool.query<{
        model_id: string;
        total_requests: string;
        ok_count: string;
        empty_count: string;
        error_count: string;
        timeout_count: string;
        avg_latency_ms: string | null;
        p95_latency_ms: string | null;
        avg_first_token_ms: string | null;
        last_request_at: Date | null;
        last_error: string | null;
        last_error_at: Date | null;
      }>(
        `SELECT model_id,
                COUNT(*)::text AS total_requests,
                COUNT(*) FILTER (WHERE outcome = 'ok')::text AS ok_count,
                COUNT(*) FILTER (WHERE outcome = 'empty')::text AS empty_count,
                COUNT(*) FILTER (WHERE outcome = 'error')::text AS error_count,
                COUNT(*) FILTER (WHERE outcome = 'timeout')::text AS timeout_count,
                ROUND(AVG(latency_ms))::text AS avg_latency_ms,
                ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms))::text AS p95_latency_ms,
                ROUND(AVG(first_token_ms) FILTER (WHERE first_token_ms IS NOT NULL))::text AS avg_first_token_ms,
                MAX(created_at) AS last_request_at,
                (ARRAY_AGG(error_summary ORDER BY created_at DESC) FILTER (WHERE outcome <> 'ok' AND error_summary <> ''))[1] AS last_error,
                MAX(created_at) FILTER (WHERE outcome <> 'ok') AS last_error_at
         FROM ai_request_logs
         WHERE created_at >= $1 AND NOT (feature = ANY($2::text[]))
         GROUP BY model_id`,
        [since.toISOString(), serviceFeatureList]
      ),
      pool.query<{
        user_id: string;
        user_name: string;
        user_email: string;
        user_role: string;
        disabled_at: Date | null;
        disabled_services: string[] | null;
        total_requests: string;
        ok_count: string;
        empty_count: string;
        error_count: string;
        timeout_count: string;
        avg_latency_ms: string | null;
        last_request_at: Date;
        top_model_id: string | null;
        total_users: string;
      }>(
        `WITH user_stats AS (
           SELECT user_id,
                  COUNT(*) AS total_requests,
                  COUNT(*) FILTER (WHERE outcome = 'ok') AS ok_count,
                  COUNT(*) FILTER (WHERE outcome = 'empty') AS empty_count,
                  COUNT(*) FILTER (WHERE outcome = 'error') AS error_count,
                  COUNT(*) FILTER (WHERE outcome = 'timeout') AS timeout_count,
                  ROUND(AVG(latency_ms)) AS avg_latency_ms,
                  MAX(created_at) AS last_request_at
           FROM ai_request_logs
           WHERE created_at >= $1 AND user_id IS NOT NULL
           GROUP BY user_id
         ),
         top_models AS (
           SELECT DISTINCT ON (user_id) user_id, model_id AS top_model_id
           FROM (
             SELECT user_id, model_id, COUNT(*) AS cnt
             FROM ai_request_logs
             WHERE created_at >= $1 AND user_id IS NOT NULL
             GROUP BY user_id, model_id
           ) sub
           ORDER BY user_id, cnt DESC, model_id ASC
         )
         SELECT u.id AS user_id,
                u.name AS user_name,
                u.email AS user_email,
                u.role AS user_role,
                u.disabled_at,
                u.disabled_services,
                s.total_requests::text,
                s.ok_count::text,
                s.empty_count::text,
                s.error_count::text,
                s.timeout_count::text,
                s.avg_latency_ms::text,
                s.last_request_at,
                tm.top_model_id,
                COUNT(*) OVER()::text AS total_users
         FROM user_stats s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN top_models tm ON tm.user_id = s.user_id
         ${userWhereSql}
         ORDER BY s.total_requests DESC, s.last_request_at DESC
         LIMIT $${userLimitIdx} OFFSET $${userOffsetIdx}`,
        userParams
      ),
      pool.query<{
        target_id: string;
        warnings_sent: string;
        last_warning_at: Date | null;
      }>(
        `SELECT target_id,
                COUNT(*)::text AS warnings_sent,
                MAX(created_at) AS last_warning_at
         FROM audit_logs
         WHERE action = 'user.usage_warning'
         GROUP BY target_id`
      ),
      pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM ai_request_logs l
         WHERE ${recentWhere}`,
        recentFilterParams
      ),
      pool.query<{
        id: string;
        user_id: string | null;
        user_name: string | null;
        user_email: string | null;
        feature: string;
        model_id: string;
        provider: string | null;
        outcome: 'ok' | 'empty' | 'error' | 'timeout';
        http_status: number | null;
        latency_ms: number;
        first_token_ms: number | null;
        error_summary: string;
        created_at: Date;
      }>(
        `SELECT l.id,
                l.user_id,
                u.name AS user_name,
                u.email AS user_email,
                l.feature,
                l.model_id,
                l.provider,
                l.outcome,
                l.http_status,
                l.latency_ms,
                l.first_token_ms,
                l.error_summary,
                l.created_at
         FROM ai_request_logs l
         LEFT JOIN users u ON u.id = l.user_id
         WHERE ${recentWhere}
         ORDER BY l.created_at DESC
         LIMIT $${recentLimitIdx} OFFSET $${recentOffsetIdx}`,
        recentPageParams
      ),
    ]);

    const sRow = summaryRes.rows[0];
    const totalRequests = Number(sRow?.total_requests || 0);
    const llmRequests = Number(sRow?.llm_requests || 0);
    const serviceRequests = Number(sRow?.service_requests || 0);
    const okCount = Number(sRow?.ok_count || 0);
    const emptyCount = Number(sRow?.empty_count || 0);
    const errorCount = Number(sRow?.error_count || 0);
    const timeoutCount = Number(sRow?.timeout_count || 0);

    const serviceStatsMap = new Map(servicesRes.rows.map((r) => [r.feature, r]));
    const geminiKeyCount = maskedTranscription?.keyCount ?? 0;
    const serperKeyCount = maskedWebSearch?.keyCount ?? 0;

    const ttsBackupLabels = [
      maskedTranscription?.hasFishApiKey
        ? `Fish Audio (${maskedTranscription.fishKeyCount} key${maskedTranscription.fishKeyCount === 1 ? '' : 's'})`
        : null,
      maskedTranscription?.hasElevenlabsApiKey
        ? `ElevenLabs (${maskedTranscription.elevenlabsKeyCount} key${maskedTranscription.elevenlabsKeyCount === 1 ? '' : 's'})`
        : null,
    ].filter(Boolean) as string[];
    const ttsAnyConfigured = Boolean(
      maskedTranscription?.configured ||
        maskedTranscription?.hasFishApiKey ||
        maskedTranscription?.hasElevenlabsApiKey
    );
    const ttsSummaryParts: string[] = [];
    if (maskedTranscription?.configured) {
      ttsSummaryParts.push(
        `Gemini (${maskedTranscription.geminiVoice}, ${geminiKeyCount} key${geminiKeyCount === 1 ? '' : 's'})`
      );
    }
    if (ttsBackupLabels.length > 0) {
      ttsSummaryParts.push(`Backup: ${ttsBackupLabels.join(' + ')}`);
    }

    const serviceDefinitions: Array<{
      serviceKey: ServiceApiFeature;
      label: string;
      provider: string;
      configured: boolean;
      configSummary: string;
      configSection: 'transcription' | 'websearch';
    }> = [
      {
        serviceKey: 'tts',
        label: 'Voice / TTS (Audio Overview)',
        provider: 'tts',
        configured: ttsAnyConfigured,
        configSummary:
          ttsSummaryParts.length > 0
            ? ttsSummaryParts.join(' · ')
            : 'No TTS provider configured',
        configSection: 'transcription',
      },
      {
        serviceKey: 'web_search',
        label: 'Web Search (Serper)',
        provider: 'serper',
        configured: Boolean(maskedWebSearch?.configured),
        configSummary: maskedWebSearch?.configured
          ? `${serperKeyCount} Serper key${serperKeyCount === 1 ? '' : 's'} (${maskedWebSearch.source})`
          : 'No Serper API key configured',
        configSection: 'websearch',
      },
      {
        serviceKey: 'web_fetch',
        label: 'Web Page Reader',
        provider: 'web-fetch',
        configured: true,
        configSummary: 'Built-in SSRF-safe reader',
        configSection: 'websearch',
      },
      {
        serviceKey: 'transcription',
        label: 'Gemini Live Transcription',
        provider: 'gemini-live',
        configured: Boolean(maskedTranscription?.configured),
        configSummary: maskedTranscription?.configured
          ? `${maskedTranscription.geminiModel} · ${geminiKeyCount} key${geminiKeyCount === 1 ? '' : 's'}`
          : 'No Gemini API key configured',
        configSection: 'transcription',
      },
    ];

    const services = serviceDefinitions.map((def) => {
      const st = serviceStatsMap.get(def.serviceKey);
      const total = Number(st?.total_requests || 0);
      const ok = Number(st?.ok_count || 0);
      const successRate = total > 0 ? Math.round((ok / total) * 1000) / 10 : 100;
      return {
        serviceKey: def.serviceKey,
        label: def.label,
        provider: def.provider,
        configured: def.configured,
        configSummary: def.configSummary,
        configSection: def.configSection,
        totalRequests: total,
        okCount: ok,
        emptyCount: Number(st?.empty_count || 0),
        errorCount: Number(st?.error_count || 0),
        timeoutCount: Number(st?.timeout_count || 0),
        successRate,
        avgLatencyMs: st?.avg_latency_ms != null ? Number(st.avg_latency_ms) : null,
        p95LatencyMs: st?.p95_latency_ms != null ? Number(st.p95_latency_ms) : null,
        lastError: st?.last_error || '',
        lastErrorAt: st?.last_error_at ? new Date(st.last_error_at).getTime() : null,
        lastRequestAt: st?.last_request_at ? new Date(st.last_request_at).getTime() : null,
        lastModelId: st?.last_model_id || '',
        health: computeModelHealthStatus({ totalRequests: total, successRate }),
      };
    });

    const modelStatsMap = new Map(modelsRes.rows.map((r) => [r.model_id, r]));
    const configuredMap = new Map(configuredModels.map((m) => [m.id, m]));
    const allModelIds = new Set<string>([
      ...configuredModels.map((m) => m.id),
      ...modelsRes.rows.map((r) => r.model_id),
    ]);

    const models: Array<{
      modelId: string;
      displayName: string;
      logo: string;
      configured: boolean;
      disabled: boolean;
      isDefault: boolean;
      totalRequests: number;
      okCount: number;
      emptyCount: number;
      errorCount: number;
      timeoutCount: number;
      successRate: number;
      avgLatencyMs: number | null;
      p95LatencyMs: number | null;
      avgFirstTokenMs: number | null;
      lastError: string;
      lastErrorAt: number | null;
      lastRequestAt: number | null;
      health: ModelHealthStatus;
    }> = [];

    for (const modelId of allModelIds) {
      const cfg = configuredMap.get(modelId);
      const st = modelStatsMap.get(modelId);
      const total = Number(st?.total_requests || 0);
      const ok = Number(st?.ok_count || 0);
      const successRate = total > 0 ? Math.round((ok / total) * 1000) / 10 : 100;
      models.push({
        modelId,
        displayName: cfg?.displayName || '',
        logo: cfg?.logo || '',
        configured: Boolean(cfg),
        disabled: Boolean(cfg?.disabled),
        isDefault: modelId === activeDefaultId,
        totalRequests: total,
        okCount: ok,
        emptyCount: Number(st?.empty_count || 0),
        errorCount: Number(st?.error_count || 0),
        timeoutCount: Number(st?.timeout_count || 0),
        successRate,
        avgLatencyMs: st?.avg_latency_ms != null ? Number(st.avg_latency_ms) : null,
        p95LatencyMs: st?.p95_latency_ms != null ? Number(st.p95_latency_ms) : null,
        avgFirstTokenMs: st?.avg_first_token_ms != null ? Number(st.avg_first_token_ms) : null,
        lastError: st?.last_error || '',
        lastErrorAt: st?.last_error_at ? new Date(st.last_error_at).getTime() : null,
        lastRequestAt: st?.last_request_at ? new Date(st.last_request_at).getTime() : null,
        health: computeModelHealthStatus({ totalRequests: total, successRate }),
      });
    }

    // Sort: failing/degraded with traffic first, then highest request volume, then configured order
    const healthRank: Record<ModelHealthStatus, number> = {
      failing: 0,
      degraded: 1,
      healthy: 2,
      idle: 3,
    };
    models.sort((a, b) => {
      if (healthRank[a.health] !== healthRank[b.health]) {
        return healthRank[a.health] - healthRank[b.health];
      }
      if (b.totalRequests !== a.totalRequests) return b.totalRequests - a.totalRequests;
      return a.modelId.localeCompare(b.modelId);
    });

    const warningsMap = new Map(
      warningsRes.rows.map((r) => [
        r.target_id,
        {
          count: Number(r.warnings_sent || 0),
          lastAt: r.last_warning_at ? new Date(r.last_warning_at).getTime() : null,
        },
      ])
    );

    const users = usersRes.rows.map((r) => {
      const total = Number(r.total_requests || 0);
      const ok = Number(r.ok_count || 0);
      const warn = warningsMap.get(r.user_id);
      const topCfg = r.top_model_id ? configuredMap.get(r.top_model_id) : undefined;
      return {
        userId: r.user_id,
        name: r.user_name,
        email: r.user_email,
        role: r.user_role,
        disabled: Boolean(r.disabled_at),
        disabledServices: normalizeDisabledServices(r.disabled_services),
        totalRequests: total,
        okCount: ok,
        emptyCount: Number(r.empty_count || 0),
        errorCount: Number(r.error_count || 0),
        timeoutCount: Number(r.timeout_count || 0),
        successRate: total > 0 ? Math.round((ok / total) * 1000) / 10 : 100,
        avgLatencyMs: r.avg_latency_ms != null ? Number(r.avg_latency_ms) : null,
        topModelId: r.top_model_id || '',
        topModelLabel: r.top_model_id
          ? formatServiceModelLabel(r.top_model_id, topCfg?.displayName)
          : '',
        lastRequestAt: new Date(r.last_request_at).getTime(),
        warningsSent: warn?.count ?? 0,
        lastWarningAt: warn?.lastAt ?? null,
      };
    });

    const recent = recentRes.rows.map((r) => {
      const cfg = configuredMap.get(r.model_id);
      return {
        id: r.id,
        userId: r.user_id,
        userName: r.user_name || 'System / Unknown',
        userEmail: r.user_email || '',
        feature: r.feature,
        modelId: r.model_id,
        provider: r.provider || '',
        modelLabel: formatServiceModelLabel(r.model_id, cfg?.displayName),
        outcome: r.outcome,
        httpStatus: r.http_status,
        latencyMs: Number(r.latency_ms) || 0,
        firstTokenMs: r.first_token_ms != null ? Number(r.first_token_ms) : null,
        errorSummary: r.error_summary || '',
        createdAt: new Date(r.created_at).getTime(),
      };
    });

    const usersTotal = Number(usersRes.rows[0]?.total_users || 0);
    const recentTotal = Number(recentCountRes.rows[0]?.total || 0);

    return NextResponse.json({
      window: windowKey in WINDOW_HOURS ? windowKey : '24h',
      windowLabel: windowSpec.label,
      summary: {
        totalRequests,
        llmRequests,
        serviceRequests,
        okCount,
        emptyCount,
        errorCount,
        timeoutCount,
        successRate: totalRequests > 0 ? Math.round((okCount / totalRequests) * 1000) / 10 : 100,
        avgLatencyMs: sRow?.avg_latency_ms != null ? Number(sRow.avg_latency_ms) : null,
        p95LatencyMs: sRow?.p95_latency_ms != null ? Number(sRow.p95_latency_ms) : null,
      },
      services,
      models,
      users,
      usersPagination: {
        page: userPage,
        pageSize: userPageSize,
        total: usersTotal,
        totalPages: Math.max(1, Math.ceil(usersTotal / userPageSize)),
      },
      recent,
      recentPagination: {
        page: recentPage,
        pageSize: recentPageSize,
        total: recentTotal,
        totalPages: Math.max(1, Math.ceil(recentTotal / recentPageSize)),
      },
    });
  } catch (err) {
    return apiError(err);
  }
}
