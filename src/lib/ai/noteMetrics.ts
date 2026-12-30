import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { getOwnedNote, type OwnedNoteRow } from '@/lib/ownership';
import {
  computeNoteRevision,
  displayNoteTitle,
  noteContentStats,
  type NoteContentStats,
} from '@/lib/noteContent';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export interface NoteArtifactCounts {
  transcriptCount: number;
  attachmentCount: number;
  hasAudio: boolean;
  flashcardCount: number;
}

export interface NoteSafetySnapshot extends NoteArtifactCounts {
  note: OwnedNoteRow;
  folder: string;
  title: string;
  displayTitle: string;
  untitled: boolean;
  stats: NoteContentStats;
  updatedAt: number;
  revision: string;
}

export interface DeleteNoteArgs {
  confirmNonEmpty?: boolean;
  expectedRevision?: string;
}

export interface DeleteGuardSummary {
  noteId: string;
  title: string;
  displayTitle: string;
  untitled: boolean;
  isEmpty: boolean;
  preview: string;
  wordCount: number;
  revision: string;
  flags: string[];
}

export type DeleteGuardResult =
  | { allowed: true; reason: 'empty' | 'confirmed' }
  | {
      allowed: false;
      code: 'not_empty' | 'revision_mismatch';
      message: string;
      summary: DeleteGuardSummary;
    };

export function emptyArtifactCounts(): NoteArtifactCounts {
  return { transcriptCount: 0, attachmentCount: 0, hasAudio: false, flashcardCount: 0 };
}

/**
 * Batch-load transcript / attachment / audio / flashcard counts for notes.
 * One query for all ids so list and search stay cheap.
 */
export async function fetchNoteArtifactCounts(
  db: Queryable,
  userId: string,
  noteIds: readonly string[]
): Promise<Map<string, NoteArtifactCounts>> {
  const ids = Array.from(new Set(noteIds.filter(Boolean)));
  const map = new Map<string, NoteArtifactCounts>();
  if (ids.length === 0) return map;
  const res = await db.query<
    QueryResultRow & {
      note_id: string;
      transcript_count: string;
      attachment_count: string;
      has_audio: boolean;
      flashcard_count: string;
    }
  >(
    `SELECT n.id AS note_id,
            (SELECT COUNT(*) FROM transcript_segments ts WHERE ts.note_id = n.id AND ts.user_id = $1)::text AS transcript_count,
            (SELECT COUNT(*) FROM attachments a WHERE a.note_id = n.id AND a.user_id = $1)::text AS attachment_count,
            EXISTS(SELECT 1 FROM audio_recordings ar WHERE ar.note_id = n.id AND ar.user_id = $1) AS has_audio,
            (SELECT COUNT(*) FROM flashcards f WHERE f.note_id = n.id AND f.user_id = $1)::text AS flashcard_count
     FROM notes n
     WHERE n.user_id = $1 AND n.id = ANY($2::uuid[])`,
    [userId, ids]
  );
  for (const r of res.rows) {
    map.set(r.note_id, {
      transcriptCount: Number(r.transcript_count) || 0,
      attachmentCount: Number(r.attachment_count) || 0,
      hasAudio: Boolean(r.has_audio),
      flashcardCount: Number(r.flashcard_count) || 0,
    });
  }
  return map;
}

/** Load a note plus everything needed to judge whether it is empty and to fingerprint it. */
export async function loadNoteSafetySnapshot(
  db: Queryable,
  userId: string,
  noteId: string
): Promise<NoteSafetySnapshot> {
  const note = await getOwnedNote(db, userId, noteId);
  const [countsMap, nbRes] = await Promise.all([
    fetchNoteArtifactCounts(db, userId, [noteId]),
    note.notebook_id
      ? db.query<{ name: string }>(`SELECT name FROM notebooks WHERE id = $1 AND user_id = $2`, [
          note.notebook_id,
          userId,
        ])
      : Promise.resolve(null),
  ]);
  const counts = countsMap.get(noteId) ?? emptyArtifactCounts();
  const folder = nbRes?.rows[0]?.name || 'Unfiled';
  const stats = noteContentStats({
    title: note.title,
    content: note.content_md,
    ...counts,
  });
  const updatedAt = new Date(note.updated_at).getTime();
  const revision = computeNoteRevision({
    title: note.title,
    content: note.content_md,
    updatedAtMs: updatedAt,
    ...counts,
  });
  return {
    note,
    folder,
    title: note.title || '',
    displayTitle: displayNoteTitle(note.title),
    untitled: !stats.hasTitle,
    stats,
    updatedAt,
    revision,
    ...counts,
  };
}

/** Build the identity summary echoed to the model and stored in previews. */
export function deleteGuardSummary(snapshot: NoteSafetySnapshot): DeleteGuardSummary {
  return {
    noteId: snapshot.note.id,
    title: snapshot.title,
    displayTitle: snapshot.displayTitle,
    untitled: snapshot.untitled,
    isEmpty: snapshot.stats.isEmpty,
    preview: snapshot.stats.preview,
    wordCount: snapshot.stats.wordCount,
    revision: snapshot.revision,
    flags: snapshot.stats.flags,
  };
}

/**
 * Pure deletion guard.
 *
 * - An empty note may be deleted directly.
 * - A non-empty note is only allowed when the caller explicitly confirmed it
 *   (`confirmNonEmpty: true`) AND supplied the current revision it reviewed
 *   (`expectedRevision`). Untitled is NOT empty.
 */
export function evaluateDeleteGuard(
  snapshot: Pick<NoteSafetySnapshot, 'stats' | 'revision' | 'note' | 'title' | 'displayTitle' | 'untitled'>,
  args: DeleteNoteArgs
): DeleteGuardResult {
  const summary: DeleteGuardSummary = {
    noteId: snapshot.note.id,
    title: snapshot.title,
    displayTitle: snapshot.displayTitle,
    untitled: snapshot.untitled,
    isEmpty: snapshot.stats.isEmpty,
    preview: snapshot.stats.preview,
    wordCount: snapshot.stats.wordCount,
    revision: snapshot.revision,
    flags: snapshot.stats.flags,
  };

  if (snapshot.stats.isEmpty) return { allowed: true, reason: 'empty' };

  const expectedRevision = (args.expectedRevision || '').trim();
  if (args.confirmNonEmpty !== true || !expectedRevision) {
    return {
      allowed: false,
      code: 'not_empty',
      message:
        'This note is NOT empty. An empty note has no title, no body, no transcript, no audio, no attachments, and no flashcards — an untitled note with content is not empty. Call get_note first, tell the user exactly which note this is (title or "untitled note" plus a short preview), and only retry with confirmNonEmpty: true and expectedRevision if they clearly want this note deleted.',
      summary,
    };
  }

  if (expectedRevision !== snapshot.revision) {
    return {
      allowed: false,
      code: 'revision_mismatch',
      message:
        'The note changed since it was read (expectedRevision does not match its current revision). Call get_note again to review the current content, then retry with the new revision if the user still wants it deleted.',
      summary,
    };
  }

  return { allowed: true, reason: 'confirmed' };
}
