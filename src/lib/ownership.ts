import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { AuthError, NotFoundError } from './api';
import { getPool } from './db';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export interface OwnedNoteRow {
  id: string;
  user_id: string;
  notebook_id: string | null;
  title: string;
  note_type: string;
  content_md: string;
  properties: Record<string, unknown>;
  tags: string[];
  is_pinned: boolean;
  is_archived: boolean;
  is_private: boolean;
  share_token: string | null;
  share_expires_at: Date | string | null;
  created_at: Date;
  updated_at: Date;
}

export interface OwnedTranscriptSegmentRow {
  speaker: string;
  start_ms: number;
  end_ms: number | null;
  text: string;
}

/**
 * Load a note only if it belongs to the given user.
 * Returns 404 for both missing and foreign notes (no existence leak).
 */
export async function getOwnedNote(
  db: Queryable,
  userId: string,
  noteId: string
): Promise<OwnedNoteRow> {
  const res = await db.query<OwnedNoteRow & QueryResultRow>(
    `SELECT id, user_id, notebook_id, title, note_type, content_md, properties, tags,
            is_pinned, is_archived, is_private, share_token, share_expires_at,
            created_at, updated_at
     FROM notes
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [noteId, userId]
  );
  const row = res.rows[0];
  if (!row) throw new NotFoundError('Note not found.');
  return row;
}

export async function assertNoteOwned(
  db: Queryable,
  userId: string,
  noteId: string
): Promise<OwnedNoteRow> {
  return getOwnedNote(db, userId, noteId);
}

export async function assertNoteOwnedOrNull(
  db: Queryable,
  userId: string,
  noteId: string | null | undefined
): Promise<OwnedNoteRow | null> {
  if (noteId === null || noteId === undefined || noteId === '') return null;
  return getOwnedNote(db, userId, noteId);
}

export interface AiNoteContext {
  note: OwnedNoteRow;
  transcript: OwnedTranscriptSegmentRow[];
}

/**
 * Load a note + transcript directly from the database for AI features.
 * Privacy-locked notes are rejected with 403; foreign/missing notes with 404.
 * This replaces trusting client-supplied note objects for AI requests.
 */
export async function loadOwnedNoteForAi(
  userId: string,
  noteId: string,
  db: Queryable = getPool()
): Promise<AiNoteContext> {
  const note = await getOwnedNote(db, userId, noteId);
  if (note.is_private) {
    throw new AuthError(403, 'This note is privacy-locked and cannot be used with AI.');
  }
  const segRes = await db.query<OwnedTranscriptSegmentRow & QueryResultRow>(
    `SELECT speaker, start_ms, end_ms, text
     FROM transcript_segments
     WHERE note_id = $1 AND user_id = $2
     ORDER BY start_ms ASC, created_at ASC`,
    [noteId, userId]
  );
  return { note, transcript: segRes.rows };
}
