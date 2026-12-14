import { PoolClient } from 'pg';
import {
  ensureDatabaseReady,
  formatMsToTimestamp,
  getPool,
  parseTimestampToMs,
  withTransaction,
} from '@/lib/db';
import { getCurrentUser, getCurrentUserId } from '@/lib/auth';
import { decryptSecret, encryptSecret } from '@/lib/crypto';
import { syncNoteChunks } from '@/lib/ai/rag';
import {
  ActionProposal,
  AiChatMessage,
  AiCitation,
  AiConfig,
  AiProviderProfile,
  AiRecipe,
  AuthUser,
  CalendarEvent,
  EMPTY_AI_CONFIG,
  Note,
  Notebook,
  NoteSnapshot,
  NoteType,
  TranscriptSegment,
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
  aiMessages: AiChatMessage[];
  aiChatSummary: string;
  aiCompactedCount: number;
}

export async function loadWorkspace(): Promise<WorkspacePayload> {
  await ensureDatabaseReady();
  const user = await getCurrentUser();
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
    chatMsgRes,
    chatSessRes,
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
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT n.id, n.notebook_id, nb.name AS notebook_name, n.title, n.note_type, n.content_md,
                n.properties, n.tags, n.is_pinned, n.is_archived, n.is_private, n.share_token, n.created_at, n.updated_at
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
        content_md: string;
        created_at: Date;
      }>(
        `SELECT id, note_id, reason, title, content_md, created_at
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
      pool.query<{
        provider: string;
        base_url: string;
        model: string;
        api_key_enc: string | null;
        temperature: number;
        tone: string;
        system_prompt: string;
      }>(
        `SELECT provider, base_url, model, api_key_enc, temperature, tone, system_prompt
         FROM system_ai_settings
         WHERE id = 1`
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
      pool.query<{
        id: string;
        role: 'user' | 'assistant';
        content: string;
        citations: AiCitation[] | null;
        insertable: string | null;
        is_error: boolean;
      }>(
        `SELECT id, role, content, citations, insertable, is_error
         FROM ai_chat_messages
         WHERE user_id = $1
         ORDER BY created_at ASC`,
        [userId]
      ),
      pool.query<{
        summary: string;
        compacted_count: number;
      }>(
        `SELECT summary, compacted_count
         FROM ai_chat_sessions
         WHERE user_id = $1`,
        [userId]
      ),
    ]);

  const snapshotsByNote = new Map<string, NoteSnapshot[]>();
  for (const row of snapRes.rows) {
    const list = snapshotsByNote.get(row.note_id) ?? [];
    list.push({
      id: row.id,
      reason: row.reason,
      savedAt: new Date(row.created_at).getTime(),
      title: row.title,
      content: row.content_md,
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
      hasTranscript: segs.length > 0,
      hasAudio: notesWithAudio.has(r.id),
      transcript: segs,
      snapshots: snapshotsByNote.get(r.id) ?? [],
      createdAt: new Date(r.created_at).getTime(),
      updatedAt: new Date(r.updated_at).getTime(),
      content: r.content_md,
    };
  });

  const sRow = settingsRes.rows[0];
  const aiConfig: AiConfig = sRow
    ? {
        provider: sRow.provider === 'custom' ? 'custom' : 'local',
        endpointUrl: sRow.base_url ? 'configured-by-admin' : '',
        model: sRow.model || '',
        apiKey: '',
        apiKeys: [],
        temperature: Number.isFinite(Number(sRow.temperature)) ? Number(sRow.temperature) : 0.3,
        tone:
          sRow.tone === 'executive' || sRow.tone === 'detailed' ? sRow.tone : 'concise',
        systemPrompt: sRow.system_prompt || EMPTY_AI_CONFIG.systemPrompt,
      }
    : { ...EMPTY_AI_CONFIG };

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

  const aiMessages: AiChatMessage[] = chatMsgRes.rows.map((r) => ({
    role: r.role,
    text: r.content,
    citations: Array.isArray(r.citations) ? r.citations : [],
    insertable: r.insertable ?? null,
    error: Boolean(r.is_error),
  }));
  const aiChatSummary = chatSessRes.rows[0]?.summary || '';
  const aiCompactedCount = Number(chatSessRes.rows[0]?.compacted_count || 0);

  return {
    user,
    notebooks,
    notes,
    aiConfig,
    recipes,
    proposals,
    calendarEvents,
    aiMessages,
    aiChatSummary,
    aiCompactedCount,
  };
}

export async function syncNoteDerivedTables(
  client: PoolClient,
  noteId: string,
  content: string,
  title?: string,
  userIdOverride?: string
): Promise<void> {
  const userId = userIdOverride || (await getCurrentUserId());

  // 1. Sync tasks
  await client.query(`DELETE FROM tasks WHERE user_id = $1 AND note_id = $2`, [
    userId,
    noteId,
  ]);
  const parsedTasks = extractTasks(content);
  for (const t of parsedTasks) {
    const validDue = t.due && /^\d{4}-\d{2}-\d{2}$/.test(t.due) ? t.due : null;
    await client.query(
      `INSERT INTO tasks (user_id, note_id, line_index, body, owner, due_date, is_done)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [userId, noteId, t.lineIndex, t.text, t.owner, validDue, t.done]
    );
  }

  // 2. Sync wiki-links
  await client.query(`DELETE FROM note_links WHERE user_id = $1 AND source_note_id = $2`, [
    userId,
    noteId,
  ]);
  const links = extractWikiLinks(content);
  if (links.length > 0) {
    const lowerLinks = links.map((l) => l.toLowerCase());
    const targets = await client.query<{ id: string }>(
      `SELECT id FROM notes
       WHERE user_id = $1 AND id != $2 AND LOWER(title) = ANY($3::text[])`,
      [userId, noteId, lowerLinks]
    );
    for (const row of targets.rows) {
      await client.query(
        `INSERT INTO note_links (source_note_id, target_note_id, user_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [noteId, row.id, userId]
      );
    }
  }

  // 3. Sync searchable note_chunks for full-text & pgvector RAG
  let resolvedTitle = title;
  if (resolvedTitle === undefined) {
    const tRes = await client.query<{ title: string }>(
      `SELECT title FROM notes WHERE id = $1 AND user_id = $2`,
      [noteId, userId]
    );
    resolvedTitle = tRes.rows[0]?.title || '';
  }
  await syncNoteChunks(client, userId, noteId, resolvedTitle, content, null);
}

export async function resolveNotebookIdByName(
  client: PoolClient,
  folderName?: string | null,
  userIdOverride?: string
): Promise<string | null> {
  if (!folderName || !folderName.trim() || folderName === 'Unfiled') {
    return null;
  }
  const userId = userIdOverride || (await getCurrentUserId());
  const clean = folderName.trim();
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM notebooks WHERE user_id = $1 AND name = $2`,
    [userId, clean]
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const created = await client.query<{ id: string }>(
    `INSERT INTO notebooks (user_id, name) VALUES ($1, $2) RETURNING id`,
    [userId, clean]
  );
  return created.rows[0].id;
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

function normalizeAiConfigFields(body: AiConfig) {
  const provider: 'local' | 'custom' = body.provider === 'custom' ? 'custom' : 'local';
  const baseUrl = (body.endpointUrl || '').trim();
  const model = (body.model || '').trim();
  const apiKeyPlain = (body.apiKey || '').trim();
  const apiKeyEncrypted = encryptSecret(apiKeyPlain);
  const rawBackupKeys = Array.isArray(body.apiKeys) ? body.apiKeys : [];
  const cleanBackupKeys = Array.from(
    new Set(
      rawBackupKeys
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim())
        .filter((k) => Boolean(k) && k !== apiKeyPlain)
    )
  );
  const apiKeysEncrypted =
    cleanBackupKeys.length > 0 ? encryptSecret(JSON.stringify(cleanBackupKeys)) : null;
  const temperature = Number.isFinite(Number(body.temperature)) ? Number(body.temperature) : 0.3;
  const tone: AiConfig['tone'] =
    body.tone === 'executive' || body.tone === 'detailed' ? body.tone : 'concise';
  const systemPrompt = body.systemPrompt || '';
  return {
    provider,
    baseUrl,
    model,
    apiKeyPlain,
    apiKeyEncrypted,
    cleanBackupKeys,
    apiKeysEncrypted,
    temperature,
    tone,
    systemPrompt,
  };
}

export async function getAiConfigFromDb(_userIdOverride?: string): Promise<AiConfig> {
  await ensureDatabaseReady();
  const res = await getPool().query<{
    provider: string;
    base_url: string;
    model: string;
    api_key_enc: string | null;
    api_keys_enc: string | null;
    temperature: number;
    tone: string;
    system_prompt: string;
    active_profile_id: string | null;
  }>(
    `SELECT provider, base_url, model, api_key_enc, api_keys_enc, temperature, tone, system_prompt, active_profile_id
     FROM system_ai_settings WHERE id = 1`
  );
  const row = res.rows[0];
  if (!row) return { ...EMPTY_AI_CONFIG };
  return {
    provider: row.provider === 'custom' ? 'custom' : 'local',
    endpointUrl: row.base_url || '',
    model: row.model || '',
    apiKey: decryptSecret(row.api_key_enc),
    apiKeys: parseBackupKeys(row.api_keys_enc),
    temperature: Number.isFinite(Number(row.temperature)) ? Number(row.temperature) : 0.3,
    tone: row.tone === 'executive' || row.tone === 'detailed' ? row.tone : 'concise',
    systemPrompt: row.system_prompt || EMPTY_AI_CONFIG.systemPrompt,
    activeProfileId: row.active_profile_id ?? null,
  };
}

export async function saveGlobalAiConfig(body: AiConfig): Promise<AiConfig> {
  await ensureDatabaseReady();
  const f = normalizeAiConfigFields(body);
  const activeProfileId = body.activeProfileId ?? null;

  await getPool().query(
    `INSERT INTO system_ai_settings (id, provider, base_url, model, api_key_enc, api_keys_enc, temperature, tone, system_prompt, active_profile_id, updated_at)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (id) DO UPDATE SET
       provider = EXCLUDED.provider,
       base_url = EXCLUDED.base_url,
       model = EXCLUDED.model,
       api_key_enc = EXCLUDED.api_key_enc,
       api_keys_enc = EXCLUDED.api_keys_enc,
       temperature = EXCLUDED.temperature,
       tone = EXCLUDED.tone,
       system_prompt = EXCLUDED.system_prompt,
       active_profile_id = EXCLUDED.active_profile_id,
       updated_at = now()`,
    [
      f.provider,
      f.baseUrl,
      f.model,
      f.apiKeyEncrypted,
      f.apiKeysEncrypted,
      f.temperature,
      f.tone,
      f.systemPrompt,
      activeProfileId,
    ]
  );

  return {
    provider: f.provider,
    endpointUrl: f.baseUrl,
    model: f.model,
    apiKey: f.apiKeyPlain,
    apiKeys: f.cleanBackupKeys,
    temperature: f.temperature,
    tone: f.tone,
    systemPrompt: f.systemPrompt,
    activeProfileId,
  };
}

export async function listAiProviderProfiles(): Promise<AiProviderProfile[]> {
  await ensureDatabaseReady();
  const res = await getPool().query<{
    id: string;
    name: string;
    provider: string;
    base_url: string;
    model: string;
    api_key_enc: string | null;
    api_keys_enc: string | null;
    temperature: number;
    tone: string;
    system_prompt: string;
    updated_at: Date;
  }>(
    `SELECT id, name, provider, base_url, model, api_key_enc, api_keys_enc, temperature, tone, system_prompt, updated_at
     FROM system_ai_profiles
     ORDER BY updated_at DESC`
  );

  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    provider: r.provider === 'custom' ? 'custom' : 'local',
    endpointUrl: r.base_url || '',
    model: r.model || '',
    apiKey: decryptSecret(r.api_key_enc),
    apiKeys: parseBackupKeys(r.api_keys_enc),
    temperature: Number.isFinite(Number(r.temperature)) ? Number(r.temperature) : 0.3,
    tone: r.tone === 'executive' || r.tone === 'detailed' ? r.tone : 'concise',
    systemPrompt: r.system_prompt || EMPTY_AI_CONFIG.systemPrompt,
    updatedAt: new Date(r.updated_at).getTime(),
  }));
}

export async function saveAiProviderProfile(input: {
  id?: string | null;
  name: string;
  config: AiConfig;
  activate?: boolean;
}): Promise<{ profile: AiProviderProfile; aiConfig?: AiConfig }> {
  await ensureDatabaseReady();
  const cleanName = input.name.trim().slice(0, 80);
  if (!cleanName) {
    throw new Error('Provider profile name is required.');
  }
  const f = normalizeAiConfigFields(input.config);
  const pool = getPool();

  let row: { id: string; updated_at: Date };
  if (input.id) {
    const upd = await pool.query<{ id: string; updated_at: Date }>(
      `UPDATE system_ai_profiles
       SET name = $1, provider = $2, base_url = $3, model = $4, api_key_enc = $5,
           api_keys_enc = $6, temperature = $7, tone = $8, system_prompt = $9, updated_at = now()
       WHERE id = $10
       RETURNING id, updated_at`,
      [
        cleanName,
        f.provider,
        f.baseUrl,
        f.model,
        f.apiKeyEncrypted,
        f.apiKeysEncrypted,
        f.temperature,
        f.tone,
        f.systemPrompt,
        input.id,
      ]
    );
    if (!upd.rows[0]) {
      throw new Error('Saved provider profile not found.');
    }
    row = upd.rows[0];
  } else {
    const ins = await pool.query<{ id: string; updated_at: Date }>(
      `INSERT INTO system_ai_profiles (name, provider, base_url, model, api_key_enc, api_keys_enc, temperature, tone, system_prompt)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, updated_at`,
      [
        cleanName,
        f.provider,
        f.baseUrl,
        f.model,
        f.apiKeyEncrypted,
        f.apiKeysEncrypted,
        f.temperature,
        f.tone,
        f.systemPrompt,
      ]
    );
    row = ins.rows[0];
  }

  const profile: AiProviderProfile = {
    id: row.id,
    name: cleanName,
    provider: f.provider,
    endpointUrl: f.baseUrl,
    model: f.model,
    apiKey: f.apiKeyPlain,
    apiKeys: f.cleanBackupKeys,
    temperature: f.temperature,
    tone: f.tone,
    systemPrompt: f.systemPrompt,
    updatedAt: new Date(row.updated_at).getTime(),
  };

  if (input.activate) {
    const aiConfig = await saveGlobalAiConfig({
      ...input.config,
      activeProfileId: profile.id,
    });
    return { profile, aiConfig };
  }

  return { profile };
}

export async function activateAiProviderProfile(profileId: string): Promise<AiConfig | null> {
  await ensureDatabaseReady();
  const pool = getPool();
  const res = await pool.query<{
    id: string;
    provider: string;
    base_url: string;
    model: string;
    api_key_enc: string | null;
    api_keys_enc: string | null;
    temperature: number;
    tone: string;
    system_prompt: string;
  }>(
    `SELECT id, provider, base_url, model, api_key_enc, api_keys_enc, temperature, tone, system_prompt
     FROM system_ai_profiles
     WHERE id = $1`,
    [profileId]
  );
  const row = res.rows[0];
  if (!row) return null;

  await pool.query(
    `INSERT INTO system_ai_settings (id, provider, base_url, model, api_key_enc, api_keys_enc, temperature, tone, system_prompt, active_profile_id, updated_at)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (id) DO UPDATE SET
       provider = EXCLUDED.provider,
       base_url = EXCLUDED.base_url,
       model = EXCLUDED.model,
       api_key_enc = EXCLUDED.api_key_enc,
       api_keys_enc = EXCLUDED.api_keys_enc,
       temperature = EXCLUDED.temperature,
       tone = EXCLUDED.tone,
       system_prompt = EXCLUDED.system_prompt,
       active_profile_id = EXCLUDED.active_profile_id,
       updated_at = now()`,
    [
      row.provider,
      row.base_url,
      row.model,
      row.api_key_enc,
      row.api_keys_enc,
      row.temperature,
      row.tone,
      row.system_prompt,
      row.id,
    ]
  );

  return {
    provider: row.provider === 'custom' ? 'custom' : 'local',
    endpointUrl: row.base_url || '',
    model: row.model || '',
    apiKey: decryptSecret(row.api_key_enc),
    apiKeys: parseBackupKeys(row.api_keys_enc),
    temperature: Number.isFinite(Number(row.temperature)) ? Number(row.temperature) : 0.3,
    tone: row.tone === 'executive' || row.tone === 'detailed' ? row.tone : 'concise',
    systemPrompt: row.system_prompt || EMPTY_AI_CONFIG.systemPrompt,
    activeProfileId: row.id,
  };
}

export async function deleteAiProviderProfile(profileId: string): Promise<boolean> {
  await ensureDatabaseReady();
  const pool = getPool();
  const res = await pool.query(`DELETE FROM system_ai_profiles WHERE id = $1`, [profileId]);
  await pool.query(
    `UPDATE system_ai_settings SET active_profile_id = NULL WHERE id = 1 AND active_profile_id = $1`,
    [profileId]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function appendTranscriptSegments(
  noteId: string,
  segments: Array<{ speaker: string; time?: string; startMs?: number; text: string }>
): Promise<TranscriptSegment[]> {
  const userId = await getCurrentUserId();
  return withTransaction(async (client) => {
    const inserted: TranscriptSegment[] = [];
    for (const seg of segments) {
      const startMs =
        typeof seg.startMs === 'number'
          ? seg.startMs
          : seg.time
          ? parseTimestampToMs(seg.time)
          : 0;
      const res = await client.query<{
        id: string;
        speaker: string;
        start_ms: number;
        text: string;
      }>(
        `INSERT INTO transcript_segments (user_id, note_id, speaker, start_ms, text)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, speaker, start_ms, text`,
        [userId, noteId, seg.speaker || 'Speaker', startMs, seg.text]
      );
      const r = res.rows[0];
      inserted.push({
        id: r.id,
        speaker: r.speaker,
        startMs: r.start_ms,
        time: formatMsToTimestamp(r.start_ms),
        text: r.text,
      });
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
    await client.query(`DELETE FROM action_proposals WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM note_snapshots WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM transcript_segments WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM audio_recordings WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM attachments WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM calendar_events WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM tasks WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM note_links WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM note_chunks WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM notes WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM notebooks WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM ai_recipes WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM ai_chat_messages WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM ai_chat_sessions WHERE user_id = $1`, [userId]);
  });
}
