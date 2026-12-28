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
import { apiError } from '@/lib/api';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const admin = await requireAdminUser();

    await ensureDatabaseReady();
    const pool = getPool();

    const [realAiConfig, realAiProfiles, countsRes, usersRes, transcriptionCfg, webSearchCfg] = await Promise.all([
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
          (SELECT COUNT(*) FROM ai_recipes)::text AS total_recipes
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
    ]);

    const c = countsRes.rows[0];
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
