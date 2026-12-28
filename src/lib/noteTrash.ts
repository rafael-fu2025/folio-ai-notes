import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { NotFoundError } from '@/lib/api';
import { computeNoteRevision, displayNoteTitle, noteContentStats, type NoteContentStats } from '@/lib/noteContent';
import { formatMsToTimestamp } from '@/lib/db';
import type { Note, NoteSnapshot, NoteType, TranscriptSegment, TrashNoteSummary } from '@/lib/types';
import { resyncWikiLinksForTitle, syncNoteDerivedTables } from '@/lib/workspaceRepo';

/**
 * Recoverable note deletion ("Trash").
 *
 * Deleting a note (from the workspace or by the AI agent) moves a full copy
 * into `note_trash` + `note_trash_blobs` for 30 days: the note row, transcript
 * segments, version snapshots, action proposals, flashcard links, and the raw
 * attachment/audio bytes. Restoring recreates everything with the original ids
 * so Markdown links such as `/api/attachments/<id>` keep working. Share tokens
 * are never restored (a deleted note's public link stays revoked).
 */

export const TRASH_RETENTION_DAYS = 30;
const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

type Queryable = Pick<Pool | PoolClient, 'query'>;

interface TrashPayloadNote {
  id: string;
  notebook_id: string | null;
  notebook_name: string | null;
  title: string;
  note_type: string;
  content_md: string;
  properties: Record<string, unknown>;
  tags: string[];
  is_pinned: boolean;
  is_archived: boolean;
  is_private: boolean;
  created_at: string;
  updated_at: string;
}

interface TrashPayloadTranscript {
  id: string;
  speaker: string;
  start_ms: number;
  end_ms: number | null;
  text: string;
  created_at: string;
}

interface TrashPayloadSnapshot {
  id: string;
  reason: string;
  title: string;
  content_md: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

interface TrashPayloadAttachment {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

interface TrashPayloadAudio {
  id: string;
  mime_type: string;
  duration_ms: number | null;
  created_at: string;
}

interface TrashPayloadProposal {
  id: string;
  target_app: string;
  title: string;
  payload: unknown;
  status: string;
  created_at: string;
}

interface TrashPayload {
  note: TrashPayloadNote;
  transcript: TrashPayloadTranscript[];
  snapshots: TrashPayloadSnapshot[];
  flashcardIds: string[];
  attachments: TrashPayloadAttachment[];
  audio: TrashPayloadAudio[];
  proposals: TrashPayloadProposal[];
}

interface TrashRow extends QueryResultRow {
  id: string;
  user_id: string;
  original_note_id: string;
  title: string;
  note_type: string;
  notebook_name: string | null;
  preview: string;
  word_count: number;
  char_count: number;
  is_empty: boolean;
  deleted_via: string;
  payload: TrashPayload | null;
  deleted_at: Date | string;
  expires_at: Date | string;
}

const SUMMARY_COLUMNS = `id, original_note_id, title, note_type, notebook_name, preview, word_count,
  char_count, is_empty, deleted_via, deleted_at, expires_at`;

function toMs(value: Date | string): number {
  return new Date(value).getTime();
}

function mapTrashSummary(row: Omit<TrashRow, 'payload' | 'user_id'>): TrashNoteSummary {
  return {
    id: row.id,
    originalNoteId: row.original_note_id,
    title: row.title || '',
    displayTitle: displayNoteTitle(row.title),
    noteType: (row.note_type || 'Note') as NoteType,
    notebookName: row.notebook_name ?? null,
    preview: row.preview || '',
    wordCount: Number(row.word_count) || 0,
    charCount: Number(row.char_count) || 0,
    isEmpty: Boolean(row.is_empty),
    deletedVia: row.deleted_via || 'user',
    deletedAt: toMs(row.deleted_at),
    expiresAt: toMs(row.expires_at),
  };
}

/** Permanently remove trash entries whose 30-day window has passed. */
export async function purgeExpiredTrash(db: Queryable, userId?: string): Promise<number> {
  const res = userId
    ? await db.query(`DELETE FROM note_trash WHERE user_id = $1 AND expires_at <= now()`, [userId])
    : await db.query(`DELETE FROM note_trash WHERE expires_at <= now()`);
  return res.rowCount ?? 0;
}

export async function listTrashSummaries(db: Queryable, userId: string): Promise<TrashNoteSummary[]> {
  await purgeExpiredTrash(db, userId);
  const res = await db.query<Omit<TrashRow, 'payload' | 'user_id'>>(
    `SELECT ${SUMMARY_COLUMNS}
     FROM note_trash
     WHERE user_id = $1 AND expires_at > now()
     ORDER BY deleted_at DESC`,
    [userId]
  );
  return res.rows.map(mapTrashSummary);
}

export async function getTrashSummary(db: Queryable, userId: string, trashId: string): Promise<TrashNoteSummary | null> {
  const res = await db.query<Omit<TrashRow, 'payload' | 'user_id'>>(
    `SELECT ${SUMMARY_COLUMNS}
     FROM note_trash
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [trashId, userId]
  );
  return res.rows[0] ? mapTrashSummary(res.rows[0]) : null;
}

/**
 * Move a note into Trash inside the caller's transaction. Returns the trash
 * row id and summary; the original note row (and everything cascading from it)
 * is then deleted.
 */
export async function moveNoteToTrash(
  client: PoolClient,
  userId: string,
  noteId: string,
  via: 'user' | 'agent' | string,
  stats?: NoteContentStats
): Promise<{ trashId: string; summary: TrashNoteSummary }> {
  const noteRes = await client.query<{
    id: string;
    notebook_id: string | null;
    notebook_name: string | null;
    title: string;
    note_type: string;
    content_md: string;
    properties: Record<string, unknown> | null;
    tags: string[] | null;
    is_pinned: boolean;
    is_archived: boolean;
    is_private: boolean;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `SELECT n.id, n.notebook_id, nb.name AS notebook_name, n.title, n.note_type, n.content_md,
            n.properties, n.tags, n.is_pinned, n.is_archived, n.is_private, n.created_at, n.updated_at
     FROM notes n
     LEFT JOIN notebooks nb ON nb.id = n.notebook_id
     WHERE n.id = $1 AND n.user_id = $2
     FOR UPDATE OF n`,
    [noteId, userId]
  );
  const note = noteRes.rows[0];
  if (!note) throw new NotFoundError('Note not found.');

  const [transRes, snapRes, attRes, audioRes, cardRes, propRes] = await Promise.all([
    client.query<{
      id: string;
      speaker: string;
      start_ms: number;
      end_ms: number | null;
      text: string;
      created_at: Date | string;
    }>(
      `SELECT id, speaker, start_ms, end_ms, text, created_at
       FROM transcript_segments WHERE note_id = $1 AND user_id = $2 ORDER BY start_ms ASC, created_at ASC`,
      [noteId, userId]
    ),
    client.query<{
      id: string;
      reason: string;
      title: string;
      content_md: string;
      metadata: Record<string, unknown> | null;
      created_at: Date | string;
    }>(
      `SELECT id, reason, title, content_md, metadata, created_at
       FROM note_snapshots WHERE note_id = $1 AND user_id = $2 ORDER BY created_at ASC`,
      [noteId, userId]
    ),
    client.query<{
      id: string;
      filename: string;
      mime_type: string;
      size_bytes: number;
      created_at: Date | string;
    }>(
      `SELECT id, filename, mime_type, size_bytes, created_at
       FROM attachments WHERE note_id = $1 AND user_id = $2 ORDER BY created_at ASC`,
      [noteId, userId]
    ),
    client.query<{
      id: string;
      mime_type: string;
      duration_ms: number | null;
      created_at: Date | string;
    }>(
      `SELECT id, mime_type, duration_ms, created_at
       FROM audio_recordings WHERE note_id = $1 AND user_id = $2 ORDER BY created_at ASC`,
      [noteId, userId]
    ),
    client.query<{ id: string }>(
      `SELECT id FROM flashcards WHERE note_id = $1 AND user_id = $2`,
      [noteId, userId]
    ),
    client.query<{
      id: string;
      target_app: string;
      title: string;
      payload: unknown;
      status: string;
      created_at: Date | string;
    }>(
      `SELECT id, target_app, title, payload, status, created_at
       FROM action_proposals WHERE note_id = $1 AND user_id = $2 ORDER BY created_at ASC`,
      [noteId, userId]
    ),
  ]);

  const payload: TrashPayload = {
    note: {
      id: note.id,
      notebook_id: note.notebook_id,
      notebook_name: note.notebook_name,
      title: note.title || '',
      note_type: note.note_type,
      content_md: note.content_md || '',
      properties: (note.properties ?? {}) as Record<string, unknown>,
      tags: note.tags ?? [],
      is_pinned: Boolean(note.is_pinned),
      is_archived: Boolean(note.is_archived),
      is_private: Boolean(note.is_private),
      created_at: new Date(note.created_at).toISOString(),
      updated_at: new Date(note.updated_at).toISOString(),
    },
    transcript: transRes.rows.map((r) => ({
      id: r.id,
      speaker: r.speaker,
      start_ms: Number(r.start_ms) || 0,
      end_ms: r.end_ms === null || r.end_ms === undefined ? null : Number(r.end_ms),
      text: r.text,
      created_at: new Date(r.created_at).toISOString(),
    })),
    snapshots: snapRes.rows.map((r) => ({
      id: r.id,
      reason: r.reason,
      title: r.title,
      content_md: r.content_md,
      metadata:
        r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata) ? r.metadata : null,
      created_at: new Date(r.created_at).toISOString(),
    })),
    flashcardIds: cardRes.rows.map((r) => r.id),
    attachments: attRes.rows.map((r) => ({
      id: r.id,
      filename: r.filename,
      mime_type: r.mime_type,
      size_bytes: Number(r.size_bytes) || 0,
      created_at: new Date(r.created_at).toISOString(),
    })),
    audio: audioRes.rows.map((r) => ({
      id: r.id,
      mime_type: r.mime_type,
      duration_ms: r.duration_ms === null || r.duration_ms === undefined ? null : Number(r.duration_ms),
      created_at: new Date(r.created_at).toISOString(),
    })),
    proposals: propRes.rows.map((r) => ({
      id: r.id,
      target_app: r.target_app,
      title: r.title,
      payload: r.payload,
      status: r.status,
      created_at: new Date(r.created_at).toISOString(),
    })),
  };

  const computed =
    stats ??
    noteContentStats({
      title: note.title,
      content: note.content_md,
      transcriptCount: transRes.rows.length,
      attachmentCount: attRes.rows.length,
      hasAudio: audioRes.rows.length > 0,
      flashcardCount: cardRes.rows.length,
    });

  const expiresAt = new Date(Date.now() + TRASH_RETENTION_MS);
  const trashRes = await client.query<{
    id: string;
    deleted_at: Date | string;
    expires_at: Date | string;
  }>(
    `INSERT INTO note_trash
       (user_id, original_note_id, title, note_type, notebook_name, preview, word_count, char_count,
        is_empty, deleted_via, payload, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)
     RETURNING id, deleted_at, expires_at`,
    [
      userId,
      note.id,
      note.title || '',
      note.note_type,
      note.notebook_name,
      computed.preview,
      computed.wordCount,
      computed.charCount,
      computed.isEmpty,
      via,
      JSON.stringify(payload),
      expiresAt,
    ]
  );
  const trash = trashRes.rows[0];

  // Copy raw bytes before the note cascade deletes them.
  if (attRes.rows.length > 0) {
    await client.query(
      `INSERT INTO note_trash_blobs (trash_id, kind, original_id, filename, mime_type, size_bytes, data, created_at)
       SELECT $1, 'attachment', a.id, a.filename, a.mime_type, a.size_bytes, a.data, a.created_at
       FROM attachments a
       WHERE a.note_id = $2 AND a.user_id = $3`,
      [trash.id, noteId, userId]
    );
  }
  if (audioRes.rows.length > 0) {
    await client.query(
      `INSERT INTO note_trash_blobs (trash_id, kind, original_id, mime_type, size_bytes, duration_ms, data, created_at)
       SELECT $1, 'audio', ar.id, ar.mime_type, octet_length(ar.data), ar.duration_ms, ar.data, ar.created_at
       FROM audio_recordings ar
       WHERE ar.note_id = $2 AND ar.user_id = $3`,
      [trash.id, noteId, userId]
    );
  }

  // The note row (and its cascades: attachments, audio, transcript, snapshots,
  // tasks, links, chunks, proposals) is removed now that a full copy is stored.
  await client.query(`DELETE FROM notes WHERE id = $1 AND user_id = $2`, [noteId, userId]);

  return {
    trashId: trash.id,
    summary: {
      id: trash.id,
      originalNoteId: note.id,
      title: note.title || '',
      displayTitle: displayNoteTitle(note.title),
      noteType: note.note_type as NoteType,
      notebookName: note.notebook_name ?? null,
      preview: computed.preview,
      wordCount: computed.wordCount,
      charCount: computed.charCount,
      isEmpty: computed.isEmpty,
      deletedVia: via,
      deletedAt: toMs(trash.deleted_at),
      expiresAt: toMs(trash.expires_at),
    },
  };
}

/**
 * Restore a trashed note inside the caller's transaction. Recreates the note,
 * transcript, snapshots, attachment/audio bytes (original ids), flashcard
 * links and action proposals, then re-syncs derived tables and wiki links.
 */
export async function restoreTrashNote(
  client: PoolClient,
  userId: string,
  trashId: string
): Promise<{ note: Note; trash: TrashNoteSummary }> {
  const trashRes = await client.query<TrashRow>(
    `SELECT id, user_id, original_note_id, title, note_type, notebook_name, preview, word_count,
            char_count, is_empty, deleted_via, payload, deleted_at, expires_at
     FROM note_trash
     WHERE id = $1 AND user_id = $2
     FOR UPDATE`,
    [trashId, userId]
  );
  const row = trashRes.rows[0];
  if (!row) throw new NotFoundError('Trashed note not found.');
  const payload = row.payload;
  if (!payload || typeof payload !== 'object' || !payload.note) {
    throw new NotFoundError('Trashed note data is missing.');
  }
  const source = payload.note;

  // Reuse the original id when it is free so internal links keep resolving;
  // otherwise mint a fresh one.
  const originalId = source.id;
  let noteId = originalId;
  const clash = await client.query<{ id: string }>(`SELECT id FROM notes WHERE id = $1 LIMIT 1`, [originalId]);
  if (clash.rows[0]) noteId = randomUUID();

  // Re-attach the notebook only if it still exists for this user.
  let notebookId: string | null = null;
  let folder = 'Unfiled';
  if (source.notebook_name) {
    const nb = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM notebooks WHERE user_id = $1 AND lower(name) = lower($2) ORDER BY created_at ASC LIMIT 1`,
      [userId, source.notebook_name]
    );
    if (nb.rows[0]) {
      notebookId = nb.rows[0].id;
      folder = nb.rows[0].name;
    }
  }

  const noteInsert = await client.query<{ updated_at: Date | string }>(
    `INSERT INTO notes
       (id, user_id, notebook_id, title, note_type, content_md, properties, tags,
        is_pinned, is_archived, is_private, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::text[], $9, $10, $11, $12, now())
     RETURNING updated_at`,
    [
      noteId,
      userId,
      notebookId,
      source.title || '',
      source.note_type || 'Note',
      source.content_md || '',
      JSON.stringify(source.properties ?? {}),
      Array.isArray(source.tags) ? source.tags : [],
      Boolean(source.is_pinned),
      Boolean(source.is_archived),
      Boolean(source.is_private),
      source.created_at || new Date().toISOString(),
    ]
  );

  // Transcript segments with their original ids.
  const transcript: TranscriptSegment[] = [];
  for (const seg of Array.isArray(payload.transcript) ? payload.transcript : []) {
    const inserted = await client.query<{ id: string; start_ms: number }>(
      `INSERT INTO transcript_segments (id, user_id, note_id, speaker, start_ms, end_ms, text, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO NOTHING
       RETURNING id, start_ms`,
      [
        seg.id || randomUUID(),
        userId,
        noteId,
        seg.speaker || 'Speaker',
        Number(seg.start_ms) || 0,
        seg.end_ms ?? null,
        seg.text || '',
        seg.created_at || new Date().toISOString(),
      ]
    );
    if (inserted.rows[0]) {
      transcript.push({
        id: inserted.rows[0].id,
        speaker: seg.speaker || 'Speaker',
        startMs: Number(inserted.rows[0].start_ms) || 0,
        time: formatMsToTimestamp(Number(inserted.rows[0].start_ms) || 0),
        text: seg.text || '',
      });
    }
  }

  // Version snapshots with their original ids.
  const snapshots: NoteSnapshot[] = [];
  for (const snap of Array.isArray(payload.snapshots) ? payload.snapshots : []) {
    const inserted = await client.query<{ id: string; created_at: Date | string }>(
      `INSERT INTO note_snapshots (id, user_id, note_id, reason, title, content_md, metadata, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
       ON CONFLICT (id) DO NOTHING
       RETURNING id, created_at`,
      [
        snap.id || randomUUID(),
        userId,
        noteId,
        snap.reason || 'Snapshot',
        snap.title || 'Untitled note',
        snap.content_md || '',
        snap.metadata ? JSON.stringify(snap.metadata) : null,
        snap.created_at || new Date().toISOString(),
      ]
    );
    if (inserted.rows[0]) {
      snapshots.push({
        id: inserted.rows[0].id,
        reason: snap.reason || 'Snapshot',
        savedAt: toMs(inserted.rows[0].created_at),
        title: snap.title || 'Untitled note',
        content: snap.content_md || '',
        metadata: snap.metadata ?? null,
      });
    }
  }

  // Attachment + audio bytes with their original ids (keeps Markdown URLs valid).
  const blobs = await client.query<{
    kind: 'attachment' | 'audio';
    original_id: string;
    filename: string | null;
    mime_type: string;
    size_bytes: number;
    duration_ms: number | null;
    data: Buffer;
    created_at: Date | string;
  }>(
    `SELECT kind, original_id, filename, mime_type, size_bytes, duration_ms, data, created_at
     FROM note_trash_blobs WHERE trash_id = $1 ORDER BY created_at ASC`,
    [trashId]
  );
  for (const blob of blobs.rows) {
    const data = Buffer.isBuffer(blob.data) ? blob.data : Buffer.from(blob.data);
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM ${blob.kind === 'attachment' ? 'attachments' : 'audio_recordings'} WHERE id = $1 LIMIT 1`,
      [blob.original_id]
    );
    const blobId = existing.rows[0] ? randomUUID() : blob.original_id;
    if (blob.kind === 'attachment') {
      await client.query(
        `INSERT INTO attachments (id, user_id, note_id, filename, mime_type, size_bytes, data, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          blobId,
          userId,
          noteId,
          blob.filename || 'attachment',
          blob.mime_type,
          Number(blob.size_bytes) || data.length,
          data,
          blob.created_at || new Date().toISOString(),
        ]
      );
    } else {
      await client.query(
        `INSERT INTO audio_recordings (id, user_id, note_id, mime_type, data, duration_ms, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          blobId,
          userId,
          noteId,
          blob.mime_type,
          data,
          blob.duration_ms ?? null,
          blob.created_at || new Date().toISOString(),
        ]
      );
    }
  }

  // Flashcard links (cards themselves survive deletion; only the link is nulled).
  if (Array.isArray(payload.flashcardIds) && payload.flashcardIds.length > 0) {
    await client.query(
      `UPDATE flashcards SET note_id = $1 WHERE user_id = $2 AND id = ANY($3::uuid[])`,
      [noteId, userId, payload.flashcardIds]
    );
  }

  // Action proposals that belonged to the note.
  for (const prop of Array.isArray(payload.proposals) ? payload.proposals : []) {
    await client.query(
      `INSERT INTO action_proposals (id, user_id, note_id, target_app, title, payload, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
       ON CONFLICT (id) DO NOTHING`,
      [
        prop.id || randomUUID(),
        userId,
        noteId,
        prop.target_app || 'notes',
        prop.title || 'Proposal',
        JSON.stringify(prop.payload ?? {}),
        prop.status === 'approved' || prop.status === 'dismissed' ? prop.status : 'pending',
        prop.created_at || new Date().toISOString(),
      ]
    );
  }

  const transcriptText = transcript.map((t) => t.text).filter(Boolean).join('\n');
  await syncNoteDerivedTables(client, noteId, source.content_md || '', source.title || '', userId, {
    isPrivate: Boolean(source.is_private),
    transcriptText,
  });
  const cleanTitle = (source.title || '').trim();
  if (cleanTitle) await resyncWikiLinksForTitle(client, userId, cleanTitle);

  await client.query(`DELETE FROM note_trash WHERE id = $1 AND user_id = $2`, [trashId, userId]);

  const hasAudio = blobs.rows.some((b) => b.kind === 'audio');
  const note: Note = {
    id: noteId,
    title: source.title || '',
    notebookId,
    folder,
    type: (source.note_type || 'Note') as NoteType,
    properties: (source.properties ?? {}) as Record<string, string>,
    tags: Array.isArray(source.tags) ? source.tags : [],
    pinned: Boolean(source.is_pinned),
    archived: Boolean(source.is_archived),
    isPrivate: Boolean(source.is_private),
    // Share tokens stay revoked after deletion.
    shareToken: null,
    shareExpiresAt: null,
    hasTranscript: transcript.length > 0,
    hasAudio,
    transcript,
    snapshots,
    snapshotsLoaded: true,
    createdAt: new Date(source.created_at || Date.now()).getTime(),
    updatedAt: toMs(noteInsert.rows[0]?.updated_at ?? new Date()),
    content: source.content_md || '',
  };

  return {
    note,
    trash: {
      id: row.id,
      originalNoteId: row.original_note_id,
      title: row.title || '',
      displayTitle: displayNoteTitle(row.title),
      noteType: (row.note_type || 'Note') as NoteType,
      notebookName: row.notebook_name ?? null,
      preview: row.preview || '',
      wordCount: Number(row.word_count) || 0,
      charCount: Number(row.char_count) || 0,
      isEmpty: Boolean(row.is_empty),
      deletedVia: row.deleted_via || 'user',
      deletedAt: toMs(row.deleted_at),
      expiresAt: toMs(row.expires_at),
    },
  };
}

/** Compute a stable content revision for a trashed note's source data (tests/diagnostics). */
export function trashPayloadRevision(payload: TrashPayload): string {
  const note = payload.note;
  return computeNoteRevision({
    title: note.title,
    content: note.content_md,
    updatedAtMs: new Date(note.updated_at).getTime(),
    transcriptCount: payload.transcript?.length ?? 0,
    attachmentCount: payload.attachments?.length ?? 0,
    hasAudio: (payload.audio?.length ?? 0) > 0,
    flashcardCount: payload.flashcardIds?.length ?? 0,
  });
}
