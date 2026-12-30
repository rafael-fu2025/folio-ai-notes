import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { normalizeRole, requireAdminUser } from '@/lib/auth';
import { normalizeTier } from '@/lib/tiers';
import { getAiConfigFromDb, listAiProviderProfiles } from '@/lib/workspaceRepo';
import { maskAiConfig, maskAiProviderProfile } from '@/lib/aiConfigMask';
import { getTranscriptionConfig, maskTranscriptionConfig } from '@/lib/transcriptionConfig';
import { getStoredWebSearchConfig, maskWebSearchConfig } from '@/lib/webSearchConfig';
import { getEmailConfig, maskEmailConfig } from '@/lib/email/config';
import { sanitizeDisabledServices } from '@/lib/services';
import { SERVICE_API_FEATURES } from '@/lib/ai/telemetry';
import { isOAuthProviderConfigured } from '@/lib/oauth';
import { isTurnstileEnabled } from '@/lib/turnstile';
import { apiError } from '@/lib/api';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const admin = await requireAdminUser();

    await ensureDatabaseReady();
    const pool = getPool();
    const serviceFeatureList = [...SERVICE_API_FEATURES];

    const [
      realAiConfig,
      realAiProfiles,
      countsRes,
      usersRes,
      transcriptionCfg,
      webSearchCfg,
      ai24hRes,
      trafficRes,
      topLocRes,
      feedbackCountsRes,
      recentFeedbackRes,
      trendRes,
      recentAuditRes,
    ] = await Promise.all([
      getAiConfigFromDb(),
      listAiProviderProfiles(),
      pool.query<{
        total_users: string;
        total_notes: string;
        total_notebooks: string;
        total_chunks: string;
        total_embeddings: string;
        total_attachments: string;
        total_audio: string;
        total_events: string;
        total_recipes: string;
        total_flashcards: string;
        total_audio_overviews: string;
        active_sessions: string;
        active_users_7d: string;
      }>(`
        SELECT
          (SELECT COUNT(*) FROM users WHERE password_hash <> '!disabled')::text AS total_users,
          (SELECT COUNT(*) FROM notes)::text AS total_notes,
          (SELECT COUNT(*) FROM notebooks)::text AS total_notebooks,
          (SELECT COUNT(*) FROM note_chunks)::text AS total_chunks,
          (SELECT COUNT(*) FROM note_chunks WHERE embedding IS NOT NULL)::text AS total_embeddings,
          (SELECT COUNT(*) FROM attachments)::text AS total_attachments,
          (SELECT COUNT(*) FROM audio_recordings)::text AS total_audio,
          (SELECT COUNT(*) FROM calendar_events)::text AS total_events,
          (SELECT COUNT(*) FROM ai_recipes)::text AS total_recipes,
          (SELECT COUNT(*) FROM flashcards)::text AS total_flashcards,
          (SELECT COUNT(*) FROM note_audio_overviews)::text AS total_audio_overviews,
          (SELECT COUNT(*) FROM user_sessions WHERE expires_at > now())::text AS active_sessions,
          (SELECT COUNT(*) FROM users WHERE password_hash <> '!disabled' AND last_login_at >= now() - interval '7 days')::text AS active_users_7d
      `),
      pool.query<{
        id: string;
        email: string;
        name: string;
        role: string;
        tier: string;
        created_at: Date;
        note_count: string;
        disabled_at: Date | null;
        disabled_reason: string | null;
        disabled_services: unknown;
        last_login_at: Date | null;
        active_sessions: string;
      }>(`
        SELECT u.id, u.email, u.name, u.role, u.tier, u.created_at,
               (SELECT COUNT(*) FROM notes n WHERE n.user_id = u.id)::text AS note_count,
               u.disabled_at, u.disabled_reason, u.disabled_services, u.last_login_at,
               (SELECT COUNT(*) FROM user_sessions s WHERE s.user_id = u.id AND s.expires_at > now())::text AS active_sessions
        FROM users u
        WHERE u.password_hash <> '!disabled'
        ORDER BY u.created_at ASC
      `),
      getTranscriptionConfig(),
      getStoredWebSearchConfig(),
      pool.query<{
        total_requests: string;
        llm_requests: string;
        tts_requests: string;
        web_search_requests: string;
        transcription_requests: string;
        ok_count: string;
        error_count: string;
        avg_latency_ms: string | null;
      }>(
        `SELECT COUNT(*)::text AS total_requests,
                COUNT(*) FILTER (WHERE NOT (feature = ANY($1::text[])))::text AS llm_requests,
                COUNT(*) FILTER (WHERE feature = 'tts')::text AS tts_requests,
                COUNT(*) FILTER (WHERE feature IN ('web_search', 'web_fetch'))::text AS web_search_requests,
                COUNT(*) FILTER (WHERE feature = 'transcription')::text AS transcription_requests,
                COUNT(*) FILTER (WHERE outcome = 'ok')::text AS ok_count,
                COUNT(*) FILTER (WHERE outcome IN ('error', 'timeout', 'empty'))::text AS error_count,
                ROUND(AVG(latency_ms))::text AS avg_latency_ms
         FROM ai_request_logs
         WHERE created_at >= now() - interval '24 hours'`,
        [serviceFeatureList]
      ),
      pool.query<{
        unique_24h: string;
        views_24h: string;
        unique_7d: string;
        views_7d: string;
      }>(`
        SELECT
          COUNT(DISTINCT visitor_hash) FILTER (WHERE created_at >= now() - interval '24 hours')::text AS unique_24h,
          COUNT(*) FILTER (WHERE created_at >= now() - interval '24 hours')::text AS views_24h,
          COUNT(DISTINCT visitor_hash)::text AS unique_7d,
          COUNT(*)::text AS views_7d
        FROM site_visits
        WHERE created_at >= now() - interval '7 days'
      `),
      pool.query<{ location: string }>(
        `SELECT NULLIF(TRIM(BOTH ', ' FROM CONCAT_WS(', ', NULLIF(city, ''), NULLIF(country, ''))), '') AS location
         FROM site_visits
         WHERE created_at >= now() - interval '7 days'
           AND (city <> '' OR country <> '')
         GROUP BY location
         ORDER BY COUNT(*) DESC
         LIMIT 1`
      ),
      pool.query<{
        new_count: string;
        open_count: string;
        total_count: string;
      }>(`
        SELECT
          COUNT(*) FILTER (WHERE status = 'new')::text AS new_count,
          COUNT(*) FILTER (WHERE status IN ('new', 'planned', 'in_progress'))::text AS open_count,
          COUNT(*)::text AS total_count
        FROM user_feedback
      `),
      pool.query<{
        id: string;
        kind: 'feature' | 'feedback' | 'bug';
        title: string;
        status: string;
        sender_name: string;
        created_at: Date;
      }>(`
        SELECT id, kind, title, status, sender_name, created_at
        FROM user_feedback
        WHERE status IN ('new', 'planned', 'in_progress')
        ORDER BY created_at DESC
        LIMIT 4
      `),
      pool.query<{
        day: string;
        ai_requests: string;
        unique_visitors: string;
      }>(`
        WITH days AS (
          SELECT generate_series(
            date_trunc('day', now() AT TIME ZONE 'UTC') - interval '6 days',
            date_trunc('day', now() AT TIME ZONE 'UTC'),
            interval '1 day'
          )::date AS day
        ),
        ai_daily AS (
          SELECT (created_at AT TIME ZONE 'UTC')::date AS day, COUNT(*) AS cnt
          FROM ai_request_logs
          WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') - interval '6 days'
          GROUP BY 1
        ),
        visit_daily AS (
          SELECT (created_at AT TIME ZONE 'UTC')::date AS day, COUNT(DISTINCT visitor_hash) AS cnt
          FROM site_visits
          WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') - interval '6 days'
          GROUP BY 1
        )
        SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
               COALESCE(a.cnt, 0)::text AS ai_requests,
               COALESCE(v.cnt, 0)::text AS unique_visitors
        FROM days d
        LEFT JOIN ai_daily a ON a.day = d.day
        LEFT JOIN visit_daily v ON v.day = d.day
        ORDER BY d.day ASC
      `),
      pool.query<{
        id: string;
        actor_name: string | null;
        action: string;
        target_type: string | null;
        created_at: Date;
      }>(`
        SELECT a.id, u.name AS actor_name, a.action, a.target_type, a.created_at
        FROM audit_logs a
        LEFT JOIN users u ON u.id = a.actor_user_id
        ORDER BY a.created_at DESC
        LIMIT 5
      `),
    ]);

    const c = countsRes.rows[0];
    const ai24 = ai24hRes.rows[0];
    const aiTotal24 = Number(ai24?.total_requests || 0);
    const aiOk24 = Number(ai24?.ok_count || 0);
    const tr = trafficRes.rows[0];
    const fb = feedbackCountsRes.rows[0];

    return NextResponse.json({
      admin,
      aiConfig: maskAiConfig(realAiConfig, { includeEndpointUrl: true, includeLogoLibrary: true }),
      logoLibrary: realAiConfig.logoLibrary ?? [],
      aiProfiles: realAiProfiles.map((profile) =>
        maskAiProviderProfile(profile, { includeEndpointUrl: true })
      ),
      transcription: maskTranscriptionConfig(transcriptionCfg),
      webSearch: maskWebSearchConfig(webSearchCfg),
      email: maskEmailConfig(getEmailConfig()),
      stats: {
        totalUsers: Number(c?.total_users || 0),
        totalNotes: Number(c?.total_notes || 0),
        totalNotebooks: Number(c?.total_notebooks || 0),
        totalChunks: Number(c?.total_chunks || 0),
        totalEmbeddings: Number(c?.total_embeddings || 0),
        totalAttachments: Number(c?.total_attachments || 0),
        totalAudioRecordings: Number(c?.total_audio || 0),
        totalCalendarEvents: Number(c?.total_events || 0),
        totalRecipes: Number(c?.total_recipes || 0),
      },
      insights: {
        ai24h: {
          totalRequests: aiTotal24,
          llmRequests: Number(ai24?.llm_requests || 0),
          ttsRequests: Number(ai24?.tts_requests || 0),
          webSearchRequests: Number(ai24?.web_search_requests || 0),
          transcriptionRequests: Number(ai24?.transcription_requests || 0),
          okCount: aiOk24,
          errorCount: Number(ai24?.error_count || 0),
          successRate: aiTotal24 > 0 ? Math.round((aiOk24 / aiTotal24) * 1000) / 10 : 100,
          avgLatencyMs: ai24?.avg_latency_ms != null ? Number(ai24.avg_latency_ms) : null,
        },
        traffic: {
          uniqueVisitors24h: Number(tr?.unique_24h || 0),
          views24h: Number(tr?.views_24h || 0),
          uniqueVisitors7d: Number(tr?.unique_7d || 0),
          views7d: Number(tr?.views_7d || 0),
          topLocation: topLocRes.rows[0]?.location || '',
        },
        feedback: {
          newCount: Number(fb?.new_count || 0),
          openCount: Number(fb?.open_count || 0),
          totalCount: Number(fb?.total_count || 0),
          recent: recentFeedbackRes.rows.map((r) => ({
            id: r.id,
            kind: r.kind,
            title: r.title,
            status: r.status,
            senderName: r.sender_name || 'Anonymous',
            createdAt: new Date(r.created_at).getTime(),
          })),
        },
        dailyTrend: trendRes.rows.map((r) => ({
          date: r.day,
          aiRequests: Number(r.ai_requests || 0),
          uniqueVisitors: Number(r.unique_visitors || 0),
        })),
        recentAudit: recentAuditRes.rows.map((r) => ({
          id: r.id,
          actorName: r.actor_name || 'System',
          action: r.action,
          targetType: r.target_type || '',
          createdAt: new Date(r.created_at).getTime(),
        })),
        activeSessions: Number(c?.active_sessions || 0),
        activeUsers7d: Number(c?.active_users_7d || 0),
        totalFlashcards: Number(c?.total_flashcards || 0),
        totalAudioOverviews: Number(c?.total_audio_overviews || 0),
        oauthGoogleConfigured: isOAuthProviderConfigured('google'),
        oauthGithubConfigured: isOAuthProviderConfigured('github'),
        turnstileConfigured: isTurnstileEnabled(),
      },
      users: usersRes.rows.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        role: normalizeRole(u.role, u.email),
        tier: normalizeTier(u.tier),
        status: u.disabled_at ? ('disabled' as const) : ('active' as const),
        disabledAt: u.disabled_at ? new Date(u.disabled_at).getTime() : null,
        disabledReason: u.disabled_reason || '',
        disabledServices: sanitizeDisabledServices(u.disabled_services),
        lastLoginAt: u.last_login_at ? new Date(u.last_login_at).getTime() : null,
        activeSessions: Number(u.active_sessions || 0),
        noteCount: Number(u.note_count || 0),
        createdAt: new Date(u.created_at).getTime(),
      })),
    });
  } catch (err) {
    return apiError(err);
  }
}
