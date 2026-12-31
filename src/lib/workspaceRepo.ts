import { PoolClient } from 'pg';
import {
  ensureDatabaseReady,
  formatMsToTimestamp,
  getPool,
  parseTimestampToMs,
  withTransaction,
} from '@/lib/db';
import { getCurrentUserId, requireUser } from '@/lib/auth';
import { decryptSecret, encryptSecret } from '@/lib/crypto';
import { syncNoteChunks } from '@/lib/ai/rag';
import {
  maskAiConfig,
  mergeAiConfigSecrets,
  type AiConfigMergeInput,
} from '@/lib/aiConfigMask';
import { normalizeKeyRotationStrategy } from '@/lib/keyRotationOptions';
import { getGeminiApiKeys, getTranscriptionConfig } from '@/lib/transcriptionConfig';
import { sanitizeModelOptions } from '@/lib/modelOptions';
import {
  activeModelLogo,
  expandModelOptionsWithLibrary,
  normalizeModelOptionsForStorage,
  sanitizeLogoLibrary,
} from '@/lib/logoLibrary';
import { NotFoundError } from '@/lib/api';
import { assertNotebookCapacityByUserId } from '@/lib/tierGuards';
import { listThreads } from '@/lib/ai/chatThreads';
import { listTrashSummaries } from '@/lib/noteTrash';
import {
  ActionProposal,
  AiConfig,
  AiModelLogo,
  AiProviderProfile,
  AiRecipe,
  AiThreadMeta,
  AuthUser,
  CalendarEvent,
  EMPTY_AI_CONFIG,
  Note,
  Notebook,
  NoteSnapshot,
  NoteType,
  TranscriptSegment,
  TrashNoteSummary,
} from '@/lib/types';
import { extractTasks, extractWikiLinks } from '@/lib/parsers/noteParser';

export interface WorkspacePayload {
  user: AuthUser;
  notebooks: Notebook[];
  notes: Note[];
  aiConfig: AiConfig;
  recipes: AiRecipe[];
  proposals: ActionProposal[];
  calendarEvents: CalendarEvent[];
  /** The user's chat threads (metadata only); messages load per thread on demand. */
  aiThreads: AiThreadMeta[];
  /** Deleted notes kept in Trash for 30 days (summary only). */
  trash: TrashNoteSummary[];
  /** Masked global transcription availability (no secrets). */
  transcription: {
    geminiConfigured: boolean;
    geminiModel: string;
    vocabulary: string;
    keyCount?: number;
  };
}

export async function loadWorkspace(): Promise<WorkspacePayload> {
  await ensureDatabaseReady();
  const user = await requireUser();
  const userId = user.id;
  const pool = getPool();

  const [
    nbRes,
    notesRes,
    snapRes,
    transRes,
    audioRes,
    settingsRes,
    recipesRes,
    propRes,
    calRes,
  ] = await Promise.all([
      pool.query<{ id: string; name: string; created_at: Date }>(
        `SELECT id, name, created_at FROM notebooks WHERE user_id = $1 ORDER BY created_at ASC`,
        [userId]
      ),
      pool.query<{
        id: string;
        notebook_id: string | null;
        notebook_name: string | null;
        title: string;
        note_type: NoteType;
        content_md: string;
        properties: Record<string, string> | null;
        tags: string[] | null;
        is_pinned: boolean;
        is_archived: boolean;
        is_private: boolean;
        share_token: string | null;
        share_expires_at: Date | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT n.id, n.notebook_id, nb.name AS notebook_name, n.title, n.note_type, n.content_md,
                n.properties, n.tags, n.is_pinned, n.is_archived, n.is_private, n.share_token,
                n.share_expires_at, n.created_at, n.updated_at
         FROM notes n
         LEFT JOIN notebooks nb ON nb.id = n.notebook_id
         WHERE n.user_id = $1
         ORDER BY n.updated_at DESC`,
        [userId]
      ),
      pool.query<{
        id: string;
        note_id: string;
        reason: string;
        title: string;
        metadata: Record<string, unknown> | null;
        created_at: Date;
      }>(
        `SELECT id, note_id, reason, title, metadata, created_at
         FROM note_snapshots
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [userId]
      ),
      pool.query<{
        id: string;
        note_id: string;
        speaker: string;
        start_ms: number;
        text: string;
      }>(
        `SELECT id, note_id, speaker, start_ms, text
         FROM transcript_segments
         WHERE user_id = $1
         ORDER BY start_ms ASC, created_at ASC`,
        [userId]
      ),
      pool.query<{ note_id: string }>(
        `SELECT DISTINCT note_id FROM audio_recordings WHERE user_id = $1`,
        [userId]
      ),
      getPool().query<AiSettingsRow>(
        `SELECT provider, base_url, model, model_display_name, model_logo, models, logo_library, api_key_enc, api_keys_enc, api_key_strategy, temperature, tone, system_prompt, active_profile_id
         FROM system_ai_settings WHERE id = 1`
      ),
      pool.query<{ id: string; name: string; prompt: string }>(
        `SELECT id, name, prompt FROM ai_recipes WHERE user_id = $1 ORDER BY created_at ASC`,
        [userId]
      ),
      pool.query<{
        id: string;
        note_id: string;
        target_app: string;
        title: string;
        payload: unknown;
        status: 'pending' | 'approved' | 'dismissed';
        created_at: Date;
      }>(
        `SELECT id, note_id, target_app, title, payload, status, created_at
         FROM action_proposals
         WHERE user_id = $1 AND status != 'dismissed'
         ORDER BY created_at DESC`,
        [userId]
      ),
      pool.query<{
        id: string;
        title: string;
        start_time: Date;
        end_time: Date | null;
        location: string | null;
        description: string | null;
        linked_note_id: string | null;
      }>(
        `SELECT id, title, start_time, end_time, location, description, linked_note_id
         FROM calendar_events
         WHERE user_id = $1
         ORDER BY start_time ASC`,
        [userId]
      ),
    ]);

  // Workspace payload carries lightweight snapshot summaries only (id, reason,
  // title, savedAt) — snapshot bodies can be large and are only needed when the
  // Version History modal is opened, which fetches them on demand.
  const snapshotsByNote = new Map<string, NoteSnapshot[]>();
  for (const row of snapRes.rows) {
    const list = snapshotsByNote.get(row.note_id) ?? [];
    list.push({
      id: row.id,
      reason: row.reason,
      savedAt: new Date(row.created_at).getTime(),
      title: row.title,
      content: '',
      metadata: null,
    });
    snapshotsByNote.set(row.note_id, list);
  }

  const transcriptByNote = new Map<string, TranscriptSegment[]>();
  for (const row of transRes.rows) {
    const list = transcriptByNote.get(row.note_id) ?? [];
    list.push({
      id: row.id,
      speaker: row.speaker,
      startMs: row.start_ms,
      time: formatMsToTimestamp(row.start_ms),
      text: row.text,
    });
    transcriptByNote.set(row.note_id, list);
  }

  const notesWithAudio = new Set(audioRes.rows.map((r) => r.note_id));

  const notebooks: Notebook[] = nbRes.rows.map((r) => ({
    id: r.id,
    name: r.name,
    createdAt: new Date(r.created_at).getTime(),
  }));

  const notes: Note[] = notesRes.rows.map((r) => {
    const segs = transcriptByNote.get(r.id) ?? [];
    return {
      id: r.id,
      title: r.title,
      notebookId: r.notebook_id,
      folder: r.notebook_name || 'Unfiled',
      type: r.note_type,
      properties: r.properties ?? {},
      tags: r.tags ?? [],
      pinned: r.is_pinned,
      archived: r.is_archived,
      isPrivate: Boolean(r.is_private),
      shareToken: r.share_token ?? null,
      shareExpiresAt: r.share_expires_at ? new Date(r.share_expires_at).getTime() : null,
      hasTranscript: segs.length > 0,
      hasAudio: notesWithAudio.has(r.id),
      transcript: segs,
      snapshots: snapshotsByNote.get(r.id) ?? [],
      snapshotsLoaded: false,
      createdAt: new Date(r.created_at).getTime(),
      updatedAt: new Date(r.updated_at).getTime(),
      content: r.content_md,
    };
  });

  // Never expose endpoint URLs, API keys, or admin-only details (hints, system
  // prompt, backup counts) to non-admin workspace clients (F-13).
  const settingsRow = settingsRes.rows[0];
  const realAiConfig: AiConfig = settingsRow ? rowToAiConfig(settingsRow) : { ...EMPTY_AI_CONFIG };
  const aiConfig: AiConfig = maskAiConfig(realAiConfig, {
    includeEndpointUrl: false,
    includeAdminDetails: user.isAdmin,
  });

  const recipes: AiRecipe[] = recipesRes.rows.map((r) => ({
    id: r.id,
    name: r.name,
    prompt: r.prompt,
  }));

  const proposals: ActionProposal[] = propRes.rows.map((r) => ({
    id: r.id,
    noteId: r.note_id,
    target: r.target_app,
    title: r.title,
    payload:
      typeof r.payload === 'string'
        ? r.payload
        : typeof (r.payload as { text?: string } | null)?.text === 'string'
        ? (r.payload as { text: string }).text
        : JSON.stringify(r.payload, null, 2),
    status: r.status,
    createdAt: new Date(r.created_at).getTime(),
  }));

  const calendarEvents: CalendarEvent[] = calRes.rows.map((r) => ({
    id: r.id,
    title: r.title,
    startTime: new Date(r.start_time).getTime(),
    endTime: r.end_time ? new Date(r.end_time).getTime() : null,
    location: r.location,
    description: r.description,
    linkedNoteId: r.linked_note_id,
  }));

  // Chat threads are metadata only; each thread's messages load on demand from
  // /api/ai/chat/threads/[id] so a workspace sync never ships whole conversations.
  const aiThreads = await listThreads(pool, userId);

  const trash = await listTrashSummaries(pool, userId);
  const transcriptionCfg = await getTranscriptionConfig();
  const geminiKeyCount = getGeminiApiKeys(transcriptionCfg).length;
  // Regular workspace members only need availability & model; keep global vocabulary
  // and key counts admin-only (F-13; live transcription receives vocabulary from the
  // gated /api/transcribe/gemini-token endpoint when transcription is allowed).
  const transcription = {
    geminiConfigured: geminiKeyCount > 0,
    geminiModel: transcriptionCfg.geminiModel,
    vocabulary: user.isAdmin ? transcriptionCfg.vocabulary : '',
    ...(user.isAdmin ? { keyCount: geminiKeyCount } : {}),
  };

  return {
    user,
    notebooks,
    notes,
    aiConfig,
    recipes,
    proposals,
    calendarEvents,
    aiThreads,
    trash,
    transcription,
  };
}

async function syncWikiLinks(
  client: PoolClient,
  userId: string,
  noteId: string,
  content: string
): Promise<void> {
  await client.query(`DELETE FROM note_links WHERE user_id = $1 AND source_note_id = $2`, [
    userId,
    noteId,
  ]);
  const links = extractWikiLinks(content);
  if (links.length === 0) return;

  const lowerLinks = Array.from(new Set(links.map((l) => l.toLowerCase())));
  await client.query(
    `INSERT INTO note_links (source_note_id, target_note_id, user_id)
     SELECT $2, id, $1
     FROM notes
     WHERE user_id = $1 AND id != $2 AND LOWER(title) = ANY($3::text[])
     ON CONFLICT DO NOTHING`,
    [userId, noteId, lowerLinks]
  );
}

type SyncNoteChunksWithOptions = (
  client: PoolClient,
  userId: string,
  noteId: string,
  title: string,
  content: string,
  aiConfig: AiConfig | null | undefined,
  options: { transcriptText?: string; skipEmbeddings?: boolean }
) => Promise<number>;

const syncChunks: SyncNoteChunksWithOptions =
  syncNoteChunks as unknown as SyncNoteChunksWithOptions;

export interface SyncNoteDerivedOptions {
  aiConfig?: AiConfig | null;
  isPrivate?: boolean;
  transcriptText?: string;
  /** Skip network embedding calls inside interactive save transactions. */
  skipEmbeddings?: boolean;
}

async function loadAiConfigForClient(client: PoolClient): Promise<AiConfig> {
  const res = await client.query<AiSettingsRow>(
    `SELECT provider, base_url, model, model_display_name, model_logo, models, logo_library, api_key_enc, api_keys_enc, api_key_strategy, temperature, tone, system_prompt, active_profile_id
     FROM system_ai_settings WHERE id = 1`
  );
  const row = res.rows[0];
  if (!row) return { ...EMPTY_AI_CONFIG };
  return rowToAiConfig(row);
}

export async function syncNoteDerivedTables(
  client: PoolClient,
  noteId: string,
  content: string,
  title?: string,
  userIdOverride?: string,
  options?: SyncNoteDerivedOptions
): Promise<void> {
  const userId = userIdOverride || (await getCurrentUserId());

  let noteRow: { title: string; is_private: boolean; note_type: string } | null = null;
  if (
    title === undefined ||
    options?.isPrivate === undefined ||
    options?.transcriptText === undefined
  ) {
    const res = await client.query<{ title: string; is_private: boolean; note_type: string }>(
      `SELECT title, is_private, note_type FROM notes WHERE id = $1 AND user_id = $2`,
      [noteId, userId]
    );
    noteRow = res.rows[0] ?? null;
  }
  const resolvedTitle = title !== undefined ? title : noteRow?.title ?? '';
  const isPrivate =
    options?.isPrivate !== undefined ? Boolean(options.isPrivate) : Boolean(noteRow?.is_private);

  // 1. Sync tasks (batched into a single INSERT for long notes)
  await client.query(`DELETE FROM tasks WHERE user_id = $1 AND note_id = $2`, [
    userId,
    noteId,
  ]);
  const parsedTasks = extractTasks(content);
  if (parsedTasks.length > 0) {
    const taskValues: string[] = [];
    const taskParams: unknown[] = [];
    let p = 1;
    for (const t of parsedTasks) {
      const validDue = t.due && /^\d{4}-\d{2}-\d{2}$/.test(t.due) ? t.due : null;
      taskValues.push(`($${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++})`);
      taskParams.push(userId, noteId, t.lineIndex, t.text, t.owner, validDue, t.done);
    }
    await client.query(
      `INSERT INTO tasks (user_id, note_id, line_index, body, owner, due_date, is_done)
       VALUES ${taskValues.join(', ')}`,
      taskParams
    );
  }

  // 2. Sync wiki-links (titles resolve to existing notes of the same user)
  await syncWikiLinks(client, userId, noteId, content);

  // 3. Sync searchable note_chunks for full-text & pgvector RAG
  if (isPrivate) {
    // Privacy-locked notes must never be indexed for retrieval.
    await client.query(`DELETE FROM note_chunks WHERE note_id = $1 AND user_id = $2`, [
      noteId,
      userId,
    ]);
    return;
  }

  let aiConfig: AiConfig | null = null;
  if (!options?.skipEmbeddings) {
    if (options && options.aiConfig !== undefined) {
      aiConfig = options.aiConfig;
    } else {
      // When the note owner's AI service is revoked, skip embedding generation
      // (chunks are still stored for full-text search) so saving notes never
      // calls the AI provider on their behalf.
      let aiDisabled = false;
      try {
        const svcRes = await client.query<{ disabled_services: unknown }>(
          `SELECT disabled_services FROM users WHERE id = $1`,
          [userId]
        );
        const disabled = svcRes.rows[0]?.disabled_services;
        aiDisabled = Array.isArray(disabled) && disabled.includes('ai');
      } catch {
        aiDisabled = false;
      }
      // Use the same client so callers inside a transaction never deadlock on the pool.
      aiConfig = aiDisabled ? null : await loadAiConfigForClient(client);
    }
  }

  let transcriptText = options?.transcriptText;
  if (transcriptText === undefined) {
    const segRes = await client.query<{ text: string }>(
      `SELECT text FROM transcript_segments
       WHERE note_id = $1 AND user_id = $2
       ORDER BY start_ms ASC, created_at ASC`,
      [noteId, userId]
    );
    transcriptText = segRes.rows.map((r) => r.text).filter(Boolean).join('\n');
  }

  await syncChunks(client, userId, noteId, resolvedTitle, content, aiConfig, {
    transcriptText,
    skipEmbeddings: options?.skipEmbeddings,
  });
}

/**
 * Re-resolve wiki-links for notes whose content references `[[title]]`.
 * Useful after a note title changes so inbound links stay accurate.
 */
export async function resyncWikiLinksForTitle(
  client: PoolClient,
  userId: string,
  title: string
): Promise<void> {
  const cleanTitle = (title || '').trim();
  if (!cleanTitle) return;
  const escaped = cleanTitle.replace(/([!%_])/g, '!$1');
  const pattern = `%[[${escaped}]]%`;
  const res = await client.query<{ id: string; content_md: string | null }>(
    `SELECT id, content_md FROM notes
     WHERE user_id = $1 AND content_md ILIKE $2 ESCAPE '!'`,
    [userId, pattern]
  );
  for (const row of res.rows) {
    await syncWikiLinks(client, userId, row.id, row.content_md || '');
  }
}

export async function resolveNotebookByName(
  client: PoolClient,
  folderName?: string | null,
  userIdOverride?: string
): Promise<{ id: string; name: string } | null> {
  const clean = (folderName || '').trim();
  if (!clean || clean.toLowerCase() === 'unfiled') {
    return null;
  }
  const userId = userIdOverride || (await getCurrentUserId());
  const existing = await client.query<{ id: string; name: string }>(
    `SELECT id, name
     FROM notebooks
     WHERE user_id = $1 AND lower(name) = lower($2)
     ORDER BY created_at ASC
     LIMIT 1`,
    [userId, clean]
  );
  if (existing.rows[0]) return existing.rows[0];

  // Implicit notebook creation must respect the same tier limits as the
  // explicit notebook endpoint.
  await assertNotebookCapacityByUserId(client, userId);

  const created = await client.query<{ id: string; name: string }>(
    `INSERT INTO notebooks (user_id, name) VALUES ($1, $2)
     ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id, name`,
    [userId, clean]
  );
  return created.rows[0] ?? null;
}

export async function resolveNotebookIdByName(
  client: PoolClient,
  folderName?: string | null,
  userIdOverride?: string
): Promise<string | null> {
  const nb = await resolveNotebookByName(client, folderName, userIdOverride);
  return nb?.id ?? null;
}

function parseBackupKeys(enc: string | null | undefined): string[] {
  const plain = decryptSecret(enc);
  if (!plain) return [];
  try {
    const parsed = JSON.parse(plain);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim())
        .filter(Boolean);
    }
  } catch {
    // ignore malformed backup key payload
  }
  return [];
}

interface AiSettingsRow {
  provider: string;
  base_url: string;
  model: string;
  model_display_name?: string | null;
  model_logo?: string | null;
  models?: unknown;
  logo_library?: unknown;
  api_key_enc: string | null;
  api_keys_enc: string | null;
  api_key_strategy?: string | null;
  temperature: number;
  tone: string;
  system_prompt: string;
  active_profile_id?: string | null;
}

interface AiProfileRow extends AiSettingsRow {
  id: string;
  name: string;
  updated_at: Date;
}

function normalizeTone(tone: string | null | undefined): AiConfig['tone'] {
  return tone === 'executive' || tone === 'detailed' ? tone : 'concise';
}

async function loadLogoLibrary(): Promise<AiModelLogo[]> {
  const res = await getPool().query<{ logo_library: unknown }>(
    `SELECT logo_library FROM system_ai_settings WHERE id = 1`
  );
  return sanitizeLogoLibrary(res.rows[0]?.logo_library);
}

async function persistLogoLibrary(library: AiModelLogo[]): Promise<void> {
  const json = JSON.stringify(library);
  const res = await getPool().query(
    `UPDATE system_ai_settings SET logo_library = $1::jsonb WHERE id = 1`,
    [json]
  );
  if ((res.rowCount ?? 0) === 0) {
    await getPool().query(
      `INSERT INTO system_ai_settings (id, logo_library) VALUES (1, $1::jsonb)
       ON CONFLICT (id) DO UPDATE SET logo_library = EXCLUDED.logo_library`,
      [json]
    );
  }
}

function rowToAiConfig(
  row: AiSettingsRow,
  libraryInput?: unknown,
  activeProfileIdOverride?: string | null
): AiConfig {
  const library = sanitizeLogoLibrary(libraryInput ?? row.logo_library);
  const models = expandModelOptionsWithLibrary(row.models, library);
  const activeProfileId =
    activeProfileIdOverride !== undefined
      ? activeProfileIdOverride
      : row.active_profile_id ?? null;
  const modelLogo =
    models.length > 0 ? activeModelLogo(models, row.model) : row.model_logo || '';
  return {
    provider: row.provider === 'custom' ? 'custom' : 'local',
    endpointUrl: row.base_url || '',
    model: row.model || '',
    modelDisplayName: row.model_display_name || '',
    modelLogo,
    models,
    logoLibrary: library,
    apiKey: decryptSecret(row.api_key_enc),
    apiKeys: parseBackupKeys(row.api_keys_enc),
    apiKeyStrategy: normalizeKeyRotationStrategy(row.api_key_strategy),
    temperature: Number.isFinite(Number(row.temperature)) ? Number(row.temperature) : 0.3,
    tone: normalizeTone(row.tone),
    systemPrompt: row.system_prompt || EMPTY_AI_CONFIG.systemPrompt,
    activeProfileId,
  };
}

function rowToAiProviderProfile(row: AiProfileRow, libraryInput?: unknown): AiProviderProfile {
  const config = rowToAiConfig(row, libraryInput);
  return {
    id: row.id,
    name: row.name,
    provider: config.provider,
    endpointUrl: config.endpointUrl,
    model: config.model,
    modelDisplayName: config.modelDisplayName || '',
    modelLogo: config.modelLogo || '',
    models: config.models || [],
    apiKey: config.apiKey,
    apiKeys: config.apiKeys ?? [],
    apiKeyStrategy: normalizeKeyRotationStrategy(config.apiKeyStrategy),
    temperature: config.temperature,
    tone: config.tone,
    systemPrompt: config.systemPrompt,
    updatedAt: new Date(row.updated_at).getTime(),
  };
}

/**
 * Encrypt secrets for storage and normalize the backup-key list (deduped and
 * never repeating the primary key).
 */
function sealAiConfigSecrets(config: AiConfig): {
  apiKeyPlain: string;
  backupKeys: string[];
  apiKeyEncrypted: string | null;
  apiKeysEncrypted: string | null;
} {
  const apiKeyPlain = (config.apiKey || '').trim();
  const backupKeys = Array.from(
    new Set(
      (Array.isArray(config.apiKeys) ? config.apiKeys : [])
        .map((k) => (typeof k === 'string' ? k.trim() : ''))
        .filter((k) => Boolean(k) && k !== apiKeyPlain)
    )
  );
  return {
    apiKeyPlain,
    backupKeys,
    apiKeyEncrypted: apiKeyPlain ? encryptSecret(apiKeyPlain) : null,
    apiKeysEncrypted: backupKeys.length > 0 ? encryptSecret(JSON.stringify(backupKeys)) : null,
  };
}

/** Ignore the client-side placeholder so stored endpoint URLs are preserved. */
function sanitizeAiConfigInput(input: AiConfigMergeInput): AiConfigMergeInput {
  const out: AiConfigMergeInput = { ...input };
  if (typeof out.endpointUrl === 'string' && out.endpointUrl.trim() === 'configured-by-admin') {
    out.endpointUrl = undefined;
  }
  return out;
}

async function persistSystemAiSettings(
  config: AiConfig,
  activeProfileId: string | null
): Promise<{ stored: ReturnType<typeof sealAiConfigSecrets>; config: AiConfig }> {
  const existingLibrary = await loadLogoLibrary();
  const normalized = normalizeModelOptionsForStorage(config.models || [], existingLibrary);
  const expandedModels = expandModelOptionsWithLibrary(normalized.models, normalized.library);
  const resolvedModelLogo =
    expandedModels.length > 0
      ? activeModelLogo(expandedModels, config.model)
      : config.modelLogo || '';
  const stored = sealAiConfigSecrets(config);
  const apiKeyStrategy = normalizeKeyRotationStrategy(config.apiKeyStrategy);
  await getPool().query(
    `INSERT INTO system_ai_settings (id, provider, base_url, model, model_display_name, model_logo, models, logo_library, api_key_enc, api_keys_enc, api_key_strategy, temperature, tone, system_prompt, active_profile_id, updated_at)
     VALUES (1, $1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, now())
     ON CONFLICT (id) DO UPDATE SET
       provider = EXCLUDED.provider,
       base_url = EXCLUDED.base_url,
       model = EXCLUDED.model,
       model_display_name = EXCLUDED.model_display_name,
       model_logo = EXCLUDED.model_logo,
       models = EXCLUDED.models,
       logo_library = EXCLUDED.logo_library,
       api_key_enc = EXCLUDED.api_key_enc,
       api_keys_enc = EXCLUDED.api_keys_enc,
       api_key_strategy = EXCLUDED.api_key_strategy,
       temperature = EXCLUDED.temperature,
       tone = EXCLUDED.tone,
       system_prompt = EXCLUDED.system_prompt,
       active_profile_id = EXCLUDED.active_profile_id,
       updated_at = now()`,
    [
      config.provider,
      config.endpointUrl,
      config.model,
      config.modelDisplayName || '',
      expandedModels.length > 0 ? '' : config.modelLogo || '',
      JSON.stringify(normalized.models),
      JSON.stringify(normalized.library),
      stored.apiKeyEncrypted,
      stored.apiKeysEncrypted,
      apiKeyStrategy,
      config.temperature,
      config.tone,
      config.systemPrompt,
      activeProfileId,
    ]
  );
  const resolvedConfig: AiConfig = {
    ...config,
    apiKeyStrategy,
    modelLogo: resolvedModelLogo,
    models: expandedModels,
    logoLibrary: normalized.library,
    activeProfileId,
  };
  return { stored, config: resolvedConfig };
}

export async function getAiConfigFromDb(_userIdOverride?: string): Promise<AiConfig> {
  await ensureDatabaseReady();
  const res = await getPool().query<AiSettingsRow>(
    `SELECT provider, base_url, model, model_display_name, model_logo, models, logo_library, api_key_enc, api_keys_enc, api_key_strategy, temperature, tone, system_prompt, active_profile_id
     FROM system_ai_settings WHERE id = 1`
  );
  const row = res.rows[0];
  if (!row) return { ...EMPTY_AI_CONFIG };
  return rowToAiConfig(row);
}

/**
 * Save the global AI configuration. Blank secrets/fields in the incoming body
 * preserve stored values (use clearApiKey/clearApiKeys to remove secrets).
 * Returns the REAL saved config (including secrets); callers must mask it.
 */
export async function saveGlobalAiConfig(body: AiConfigMergeInput): Promise<AiConfig> {
  await ensureDatabaseReady();
  const existing = await getAiConfigFromDb();
  const merged = mergeAiConfigSecrets(sanitizeAiConfigInput(body), existing);
  const activeProfileId = merged.activeProfileId ?? null;

  const persisted = await persistSystemAiSettings(merged, activeProfileId);

  return {
    ...persisted.config,
    apiKey: persisted.stored.apiKeyPlain,
    apiKeys: persisted.stored.backupKeys,
    activeProfileId,
  };
}

/**
 * Returns REAL profiles including decrypted keys; admin routes mask them.
 */
export async function listAiProviderProfiles(): Promise<AiProviderProfile[]> {
  await ensureDatabaseReady();
  const library = await loadLogoLibrary();
  const res = await getPool().query<AiProfileRow>(
    `SELECT id, name, provider, base_url, model, model_display_name, model_logo, models, api_key_enc, api_keys_enc, api_key_strategy, temperature, tone, system_prompt, updated_at
     FROM system_ai_profiles
     ORDER BY updated_at DESC`
  );

  return res.rows.map((row) => rowToAiProviderProfile(row, library));
}

export async function saveAiProviderProfile(input: {
  id?: string | null;
  name: string;
  config: AiConfigMergeInput;
  activate?: boolean;
}): Promise<{ profile: AiProviderProfile; aiConfig?: AiConfig; logoLibrary: AiModelLogo[] }> {
  await ensureDatabaseReady();
  const cleanName = input.name.trim().slice(0, 80);
  if (!cleanName) {
    throw new Error('Provider profile name is required.');
  }
  const pool = getPool();

  let existingProfile: AiProfileRow | null = null;
  if (input.id) {
    const ex = await pool.query<AiProfileRow>(
      `SELECT id, name, provider, base_url, model, model_display_name, model_logo, models, api_key_enc, api_keys_enc, api_key_strategy, temperature, tone, system_prompt, updated_at
       FROM system_ai_profiles
       WHERE id = $1`,
      [input.id]
    );
    existingProfile = ex.rows[0] ?? null;
    if (!existingProfile) {
      throw new Error('Saved provider profile not found.');
    }
  }

  const library = await loadLogoLibrary();
  const baseConfig: AiConfig = existingProfile
    ? rowToAiConfig(existingProfile, library)
    : { ...EMPTY_AI_CONFIG, endpointUrl: '', model: '' };
  const merged = mergeAiConfigSecrets(sanitizeAiConfigInput(input.config), baseConfig);
  const normalized = normalizeModelOptionsForStorage(merged.models || [], library);
  const expandedModels = expandModelOptionsWithLibrary(normalized.models, normalized.library);
  const resolvedModelLogo =
    expandedModels.length > 0
      ? activeModelLogo(expandedModels, merged.model)
      : merged.modelLogo || '';
  const storedModelLogo = expandedModels.length > 0 ? '' : merged.modelLogo || '';
  await persistLogoLibrary(normalized.library);
  const stored = sealAiConfigSecrets(merged);
  const apiKeyStrategy = normalizeKeyRotationStrategy(merged.apiKeyStrategy);

  let row: { id: string; updated_at: Date };
  if (input.id) {
    const upd = await pool.query<{ id: string; updated_at: Date }>(
      `UPDATE system_ai_profiles
       SET name = $1, provider = $2, base_url = $3, model = $4, model_display_name = $5, model_logo = $6,
           models = $7::jsonb, api_key_enc = $8, api_keys_enc = $9, api_key_strategy = $10, temperature = $11, tone = $12,
           system_prompt = $13, updated_at = now()
       WHERE id = $14
       RETURNING id, updated_at`,
      [
        cleanName,
        merged.provider,
        merged.endpointUrl,
        merged.model,
        merged.modelDisplayName || '',
        storedModelLogo,
        JSON.stringify(normalized.models),
        stored.apiKeyEncrypted,
        stored.apiKeysEncrypted,
        apiKeyStrategy,
        merged.temperature,
        merged.tone,
        merged.systemPrompt,
        input.id,
      ]
    );
    if (!upd.rows[0]) {
      throw new Error('Saved provider profile not found.');
    }
    row = upd.rows[0];
  } else {
    const ins = await pool.query<{ id: string; updated_at: Date }>(
      `INSERT INTO system_ai_profiles (name, provider, base_url, model, model_display_name, model_logo, models, api_key_enc, api_keys_enc, api_key_strategy, temperature, tone, system_prompt)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13)
       RETURNING id, updated_at`,
      [
        cleanName,
        merged.provider,
        merged.endpointUrl,
        merged.model,
        merged.modelDisplayName || '',
        storedModelLogo,
        JSON.stringify(normalized.models),
        stored.apiKeyEncrypted,
        stored.apiKeysEncrypted,
        apiKeyStrategy,
        merged.temperature,
        merged.tone,
        merged.systemPrompt,
      ]
    );
    row = ins.rows[0];
  }

  const profile: AiProviderProfile = {
    id: row.id,
    name: cleanName,
    provider: merged.provider,
    endpointUrl: merged.endpointUrl,
    model: merged.model,
    modelDisplayName: merged.modelDisplayName || '',
    modelLogo: resolvedModelLogo,
    models: expandedModels,
    apiKey: stored.apiKeyPlain,
    apiKeys: stored.backupKeys,
    apiKeyStrategy,
    temperature: merged.temperature,
    tone: merged.tone,
    systemPrompt: merged.systemPrompt,
    updatedAt: new Date(row.updated_at).getTime(),
  };

  if (input.activate) {
    const activeConfig: AiConfig = {
      provider: merged.provider,
      endpointUrl: merged.endpointUrl,
      model: merged.model,
      modelDisplayName: merged.modelDisplayName || '',
      modelLogo: resolvedModelLogo,
      models: expandedModels,
      logoLibrary: normalized.library,
      apiKey: stored.apiKeyPlain,
      apiKeys: stored.backupKeys,
      apiKeyStrategy,
      temperature: merged.temperature,
      tone: merged.tone,
      systemPrompt: merged.systemPrompt,
      activeProfileId: profile.id,
    };
    const persisted = await persistSystemAiSettings(activeConfig, profile.id);
    return {
      profile,
      aiConfig: {
        ...persisted.config,
        apiKey: persisted.stored.apiKeyPlain,
        apiKeys: persisted.stored.backupKeys,
        activeProfileId: profile.id,
      },
      logoLibrary: persisted.config.logoLibrary ?? normalized.library,
    };
  }

  return { profile, logoLibrary: normalized.library };
}

export async function activateAiProviderProfile(profileId: string): Promise<AiConfig | null> {
  await ensureDatabaseReady();
  const pool = getPool();
  const library = await loadLogoLibrary();
  const res = await pool.query<AiProfileRow>(
    `SELECT id, name, provider, base_url, model, model_display_name, model_logo, models, api_key_enc, api_keys_enc, api_key_strategy, temperature, tone, system_prompt, updated_at
     FROM system_ai_profiles
     WHERE id = $1`,
    [profileId]
  );
  const row = res.rows[0];
  if (!row) return null;

  const config = rowToAiConfig(row, library);
  const activeConfig: AiConfig = { ...config, activeProfileId: row.id };
  const persisted = await persistSystemAiSettings(activeConfig, row.id);
  return {
    ...persisted.config,
    apiKey: persisted.stored.apiKeyPlain,
    apiKeys: persisted.stored.backupKeys,
    activeProfileId: row.id,
  };
}

export async function deleteAiProviderProfile(profileId: string): Promise<boolean> {
  await ensureDatabaseReady();
  const pool = getPool();
  const res = await pool.query(`DELETE FROM system_ai_profiles WHERE id = $1`, [profileId]);
  // Keep the live AI settings values; only clear the active profile pointer.
  await pool.query(
    `UPDATE system_ai_settings SET active_profile_id = NULL WHERE id = 1 AND active_profile_id = $1`,
    [profileId]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function appendTranscriptSegments(
  noteId: string,
  segments: Array<{
    speaker?: string;
    time?: string;
    startMs?: number;
    endMs?: number;
    text: string;
  }>
): Promise<TranscriptSegment[]> {
  const userId = await getCurrentUserId();
  return withTransaction(async (client) => {
    const owned = await client.query<{ id: string }>(
      `SELECT id FROM notes WHERE id = $1 AND user_id = $2`,
      [noteId, userId]
    );
    if (!owned.rows[0]) {
      throw new NotFoundError('Note not found.');
    }

    const normalized = segments.map((seg) => {
      const startMs =
        typeof seg.startMs === 'number' && Number.isFinite(seg.startMs)
          ? Math.max(0, Math.round(seg.startMs))
          : seg.time
          ? Math.max(0, parseTimestampToMs(seg.time))
          : 0;
      const endMs =
        typeof seg.endMs === 'number' && Number.isFinite(seg.endMs)
          ? Math.max(0, Math.round(seg.endMs))
          : null;
      return {
        speaker: (seg.speaker || '').trim() || 'Speaker',
        startMs,
        endMs,
        text: seg.text,
      };
    });

    for (let i = 0; i < normalized.length; i++) {
      if (normalized[i].endMs === null && i + 1 < normalized.length) {
        const nextStart = normalized[i + 1].startMs;
        if (nextStart > normalized[i].startMs) {
          normalized[i].endMs = nextStart;
        }
      }
    }

    const inserted: TranscriptSegment[] = [];
    const BATCH_SIZE = 100;
    for (let start = 0; start < normalized.length; start += BATCH_SIZE) {
      const batch = normalized.slice(start, start + BATCH_SIZE);
      const valuesSql: string[] = [];
      const params: unknown[] = [];
      let p = 1;
      for (const seg of batch) {
        valuesSql.push(`($${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++})`);
        params.push(userId, noteId, seg.speaker, seg.startMs, seg.endMs, seg.text);
      }
      const res = await client.query<{
        id: string;
        speaker: string;
        start_ms: number;
        text: string;
      }>(
        `INSERT INTO transcript_segments (user_id, note_id, speaker, start_ms, end_ms, text)
         VALUES ${valuesSql.join(', ')}
         RETURNING id, speaker, start_ms, text`,
        params
      );
      for (const r of res.rows) {
        inserted.push({
          id: r.id,
          speaker: r.speaker,
          startMs: r.start_ms,
          time: formatMsToTimestamp(r.start_ms),
          text: r.text,
        });
      }
    }
    await client.query(`UPDATE notes SET updated_at = now() WHERE id = $1 AND user_id = $2`, [
      noteId,
      userId,
    ]);
    return inserted;
  });
}

export async function clearWorkspaceData(): Promise<void> {
  const userId = await getCurrentUserId();
  await withTransaction(async (client) => {
    const userTables = [
      'password_reset_tokens',
      'action_proposals',
      'note_snapshots',
      'transcript_segments',
      'audio_recordings',
      'attachments',
      'calendar_events',
      'tasks',
      'note_links',
      'note_chunks',
      'flashcards',
      'note_audio_overviews',
      'ai_chat_threads',
      'ai_chat_messages',
      'ai_chat_sessions',
      'chat_attachments',
      'whiteboard_boards',
      'ai_recipes',
      'notes',
      'notebooks',
    ];
    for (const table of userTables) {
      await client.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
    }
  });
}
