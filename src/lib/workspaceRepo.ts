import { PoolClient } from 'pg';
import {
  DEFAULT_USER_ID,
  ensureDatabaseReady,
  formatMsToTimestamp,
  getPool,
  parseTimestampToMs,
  withTransaction,
} from '@/lib/db';
import {
  ActionProposal,
  AiConfig,
  AiRecipe,
  EMPTY_AI_CONFIG,
  Note,
  Notebook,
  NoteSnapshot,
  NoteType,
  TranscriptSegment,
} from '@/lib/types';
import { extractTasks, extractWikiLinks } from '@/lib/parsers/noteParser';

export interface WorkspacePayload {
  notebooks: Notebook[];
  notes: Note[];
  aiConfig: AiConfig;
  recipes: AiRecipe[];
  proposals: ActionProposal[];
}

export async function loadWorkspace(): Promise<WorkspacePayload> {
  await ensureDatabaseReady();
  const pool = getPool();

  const [nbRes, notesRes, snapRes, transRes, settingsRes, recipesRes, propRes] = await Promise.all([
    pool.query<{ id: string; name: string; created_at: Date }>(
      `SELECT id, name, created_at FROM notebooks WHERE user_id = $1 ORDER BY created_at ASC`,
      [DEFAULT_USER_ID]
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
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT n.id, n.notebook_id, nb.name AS notebook_name, n.title, n.note_type, n.content_md,
              n.properties, n.tags, n.is_pinned, n.is_archived, n.created_at, n.updated_at
       FROM notes n
       LEFT JOIN notebooks nb ON nb.id = n.notebook_id
       WHERE n.user_id = $1
       ORDER BY n.updated_at DESC`,
      [DEFAULT_USER_ID]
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
      [DEFAULT_USER_ID]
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
      [DEFAULT_USER_ID]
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
       FROM ai_settings
       WHERE user_id = $1`,
      [DEFAULT_USER_ID]
    ),
    pool.query<{ id: string; name: string; prompt: string }>(
      `SELECT id, name, prompt FROM ai_recipes WHERE user_id = $1 ORDER BY created_at ASC`,
      [DEFAULT_USER_ID]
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
      [DEFAULT_USER_ID]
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
      hasTranscript: segs.length > 0,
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
        endpointUrl: sRow.base_url || '',
        model: sRow.model || '',
        apiKey: sRow.api_key_enc || '',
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

  return { notebooks, notes, aiConfig, recipes, proposals };
}

export async function syncNoteDerivedTables(
  client: PoolClient,
  noteId: string,
  content: string
): Promise<void> {
  // 1. Sync tasks
  await client.query(`DELETE FROM tasks WHERE user_id = $1 AND note_id = $2`, [
    DEFAULT_USER_ID,
    noteId,
  ]);
  const parsedTasks = extractTasks(content);
  for (const t of parsedTasks) {
    const validDue = t.due && /^\d{4}-\d{2}-\d{2}$/.test(t.due) ? t.due : null;
    await client.query(
      `INSERT INTO tasks (user_id, note_id, line_index, body, owner, due_date, is_done)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [DEFAULT_USER_ID, noteId, t.lineIndex, t.text, t.owner, validDue, t.done]
    );
  }

  // 2. Sync wiki-links
  await client.query(`DELETE FROM note_links WHERE user_id = $1 AND source_note_id = $2`, [
    DEFAULT_USER_ID,
    noteId,
  ]);
  const links = extractWikiLinks(content);
  if (links.length > 0) {
    const lowerLinks = links.map((l) => l.toLowerCase());
    const targets = await client.query<{ id: string }>(
      `SELECT id FROM notes
       WHERE user_id = $1 AND id != $2 AND LOWER(title) = ANY($3::text[])`,
      [DEFAULT_USER_ID, noteId, lowerLinks]
    );
    for (const row of targets.rows) {
      await client.query(
        `INSERT INTO note_links (source_note_id, target_note_id, user_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [noteId, row.id, DEFAULT_USER_ID]
      );
    }
  }
}

export async function resolveNotebookIdByName(
  client: PoolClient,
  folderName?: string | null
): Promise<string | null> {
  if (!folderName || !folderName.trim() || folderName === 'Unfiled') {
    return null;
  }
  const clean = folderName.trim();
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM notebooks WHERE user_id = $1 AND name = $2`,
    [DEFAULT_USER_ID, clean]
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const created = await client.query<{ id: string }>(
    `INSERT INTO notebooks (user_id, name) VALUES ($1, $2) RETURNING id`,
    [DEFAULT_USER_ID, clean]
  );
  return created.rows[0].id;
}

export async function getAiConfigFromDb(): Promise<AiConfig> {
  await ensureDatabaseReady();
  const res = await getPool().query<{
    provider: string;
    base_url: string;
    model: string;
    api_key_enc: string | null;
    temperature: number;
    tone: string;
    system_prompt: string;
  }>(
    `SELECT provider, base_url, model, api_key_enc, temperature, tone, system_prompt
     FROM ai_settings WHERE user_id = $1`,
    [DEFAULT_USER_ID]
  );
  const row = res.rows[0];
  if (!row) return { ...EMPTY_AI_CONFIG };
  return {
    provider: row.provider === 'custom' ? 'custom' : 'local',
    endpointUrl: row.base_url || '',
    model: row.model || '',
    apiKey: row.api_key_enc || '',
    temperature: Number.isFinite(Number(row.temperature)) ? Number(row.temperature) : 0.3,
    tone: row.tone === 'executive' || row.tone === 'detailed' ? row.tone : 'concise',
    systemPrompt: row.system_prompt || EMPTY_AI_CONFIG.systemPrompt,
  };
}

export async function appendTranscriptSegments(
  noteId: string,
  segments: Array<{ speaker: string; time?: string; startMs?: number; text: string }>
): Promise<TranscriptSegment[]> {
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
        [DEFAULT_USER_ID, noteId, seg.speaker || 'Speaker', startMs, seg.text]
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
      DEFAULT_USER_ID,
    ]);
    return inserted;
  });
}

export async function clearWorkspaceData(): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(`DELETE FROM action_proposals WHERE user_id = $1`, [DEFAULT_USER_ID]);
    await client.query(`DELETE FROM note_snapshots WHERE user_id = $1`, [DEFAULT_USER_ID]);
    await client.query(`DELETE FROM transcript_segments WHERE user_id = $1`, [DEFAULT_USER_ID]);
    await client.query(`DELETE FROM tasks WHERE user_id = $1`, [DEFAULT_USER_ID]);
    await client.query(`DELETE FROM note_links WHERE user_id = $1`, [DEFAULT_USER_ID]);
    await client.query(`DELETE FROM note_chunks WHERE user_id = $1`, [DEFAULT_USER_ID]);
    await client.query(`DELETE FROM notes WHERE user_id = $1`, [DEFAULT_USER_ID]);
    await client.query(`DELETE FROM notebooks WHERE user_id = $1`, [DEFAULT_USER_ID]);
    await client.query(`DELETE FROM ai_recipes WHERE user_id = $1`, [DEFAULT_USER_ID]);
  });
}
