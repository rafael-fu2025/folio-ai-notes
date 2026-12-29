import { NextResponse } from 'next/server';
import { ensureDatabaseReady, formatMsToTimestamp, getPool, withTransaction } from '@/lib/db';
import { getCurrentUserId, requireUser } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { getOwnedNote } from '@/lib/ownership';
import { moveNoteToTrash } from '@/lib/noteTrash';
import { assertNoteCapacity } from '@/lib/tierGuards';
import {
  resyncWikiLinksForTitle,
  resolveNotebookByName,
  syncNoteDerivedTables,
} from '@/lib/workspaceRepo';
import {
  apiError,
  assertSameOrigin,
  NotFoundError,
  parseUuidParam,
  readJson,
} from '@/lib/api';
import { notePatchSchema } from '@/lib/validation';
import { Note, NoteSnapshot, NoteType, TranscriptSegment } from '@/lib/types';

export const dynamic = 'force-dynamic';

const MAX_JSON_BYTES = 5 * 1024 * 1024;

function toMsOrNull(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await getCurrentUserId();
    const noteId = parseUuidParam((await context.params).id);
    await ensureDatabaseReady();
    const pool = getPool();

    const noteRes = await pool.query<{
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
      share_expires_at: Date | string | null;
      has_transcript: boolean;
      has_audio: boolean;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT n.id, n.notebook_id, nb.name AS notebook_name, n.title, n.note_type, n.content_md,
              n.properties, n.tags, n.is_pinned, n.is_archived, n.is_private, n.share_token,
              n.share_expires_at, n.created_at, n.updated_at,
              EXISTS(
                SELECT 1 FROM transcript_segments ts
                WHERE ts.note_id = n.id AND ts.user_id = n.user_id
              ) AS has_transcript,
              EXISTS(
                SELECT 1 FROM audio_recordings ar
                WHERE ar.note_id = n.id AND ar.user_id = n.user_id
              ) AS has_audio
       FROM notes n
       LEFT JOIN notebooks nb ON nb.id = n.notebook_id
       WHERE n.id = $1 AND n.user_id = $2
       LIMIT 1`,
      [noteId, userId]
    );
    const row = noteRes.rows[0];
    if (!row) {
      throw new NotFoundError('Note not found.');
    }

    const [snapRes, transRes] = await Promise.all([
      pool.query<{
        id: string;
        reason: string;
        title: string;
        content_md: string;
        metadata: Record<string, unknown> | null;
        created_at: Date;
      }>(
        `SELECT id, reason, title, content_md,
                CASE WHEN metadata IS NULL OR jsonb_typeof(metadata) = 'object' THEN metadata ELSE NULL END AS metadata,
                created_at
         FROM note_snapshots
         WHERE note_id = $1 AND user_id = $2
         ORDER BY created_at DESC`,
        [noteId, userId]
      ),
      pool.query<{
        id: string;
        speaker: string;
        start_ms: number;
        text: string;
      }>(
        `SELECT id, speaker, start_ms, text
         FROM transcript_segments
         WHERE note_id = $1 AND user_id = $2
         ORDER BY start_ms ASC, created_at ASC`,
        [noteId, userId]
      ),
    ]);

    const snapshots: NoteSnapshot[] = snapRes.rows.map((s) => ({
      id: s.id,
      reason: s.reason,
      savedAt: new Date(s.created_at).getTime(),
      title: s.title,
      content: s.content_md,
      metadata:
        s.metadata && typeof s.metadata === 'object' && !Array.isArray(s.metadata)
          ? s.metadata
          : null,
    }));

    const transcript: TranscriptSegment[] = transRes.rows.map((t) => ({
      id: t.id,
      speaker: t.speaker,
      startMs: t.start_ms,
      time: formatMsToTimestamp(t.start_ms),
      text: t.text,
    }));

    const note: Note = {
      id: row.id,
      title: row.title,
      notebookId: row.notebook_id,
      folder: row.notebook_name || 'Unfiled',
      type: row.note_type,
      properties: row.properties ?? {},
      tags: row.tags ?? [],
      pinned: row.is_pinned,
      archived: row.is_archived,
      isPrivate: Boolean(row.is_private),
      shareToken: row.share_token ?? null,
      shareExpiresAt: toMsOrNull(row.share_expires_at),
      hasTranscript: Boolean(row.has_transcript),
      hasAudio: Boolean(row.has_audio),
      transcript,
      snapshots,
      snapshotsLoaded: true,
      createdAt: new Date(row.created_at).getTime(),
      updatedAt: new Date(row.updated_at).getTime(),
      content: row.content_md,
    };

    return NextResponse.json(note);
  } catch (err) {
    return apiError(err);
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const userId = user.id;
    assertSameOrigin(req);
    const noteId = parseUuidParam((await context.params).id);
    const body = await readJson(req, notePatchSchema, MAX_JSON_BYTES);

    const updated = await withTransaction(async (client) => {
      const existing = await getOwnedNote(client, userId, noteId);

      const sets: string[] = [];
      const params: unknown[] = [];
      let idx = 1;

      if (body.title !== undefined) {
        sets.push(`title = $${idx++}`);
        params.push(body.title);
      }
      if (body.folder !== undefined) {
        const notebookId = (await resolveNotebookByName(client, body.folder, userId))?.id ?? null;
        sets.push(`notebook_id = $${idx++}`);
        params.push(notebookId);
      }
      if (body.type !== undefined) {
        sets.push(`note_type = $${idx++}`);
        params.push(body.type);
      }
      if (body.content !== undefined) {
        sets.push(`content_md = $${idx++}`);
        params.push(body.content);
      }
      if (body.tags !== undefined) {
        sets.push(`tags = $${idx++}::text[]`);
        params.push(body.tags);
      }
      if (body.properties !== undefined) {
        sets.push(`properties = $${idx++}::jsonb`);
        params.push(JSON.stringify(body.properties));
      }
      if (body.pinned !== undefined) {
        sets.push(`is_pinned = $${idx++}`);
        params.push(body.pinned);
      }
      if (body.archived !== undefined) {
        if (body.archived === false && existing.is_archived === true) {
          await assertNoteCapacity(client, user);
        }
        sets.push(`is_archived = $${idx++}`);
        params.push(body.archived);
      }
      if (body.isPrivate !== undefined) {
        sets.push(`is_private = $${idx++}`);
        params.push(Boolean(body.isPrivate));
        if (body.isPrivate === true) {
          sets.push('share_token = NULL', 'share_expires_at = NULL');
        }
      }

      sets.push(`updated_at = now()`);
      const idParam = `$${idx++}`;
      const userParam = `$${idx++}`;
      params.push(noteId, userId);

      const res = await client.query<{
        id: string;
        notebook_id: string | null;
        updated_at: Date;
      }>(
        `UPDATE notes SET ${sets.join(', ')}
         WHERE id = ${idParam} AND user_id = ${userParam}
         RETURNING id, notebook_id, updated_at`,
        params
      );
      if (!res.rows[0]) {
        throw new NotFoundError('Note not found.');
      }

      let resolvedFolder = 'Unfiled';
      const nextNotebookId = res.rows[0].notebook_id;
      if (nextNotebookId) {
        const nbRes = await client.query<{ name: string }>(
          `SELECT name FROM notebooks WHERE id = $1 AND user_id = $2 LIMIT 1`,
          [nextNotebookId, userId]
        );
        if (nbRes.rows[0]?.name) {
          resolvedFolder = nbRes.rows[0].name;
        }
      }

      if (body.content !== undefined || body.title !== undefined || body.isPrivate !== undefined) {
        const nextContent = body.content !== undefined ? body.content : existing.content_md;
        const nextTitle = body.title !== undefined ? body.title : existing.title;
        const nextIsPrivate =
          body.isPrivate !== undefined ? Boolean(body.isPrivate) : existing.is_private;
        // Never make blocking network embedding calls inside an interactive save
        // transaction: reuse cached embeddings and update full-text chunks in ~50ms.
        await syncNoteDerivedTables(client, noteId, nextContent, nextTitle, userId, {
          isPrivate: nextIsPrivate,
          skipEmbeddings: true,
        });
      }

      // Keep wiki-links accurate when a title changes: re-resolve inbound links
      // that referenced the old title and backfill links to the new title.
      if (body.title !== undefined && body.title !== existing.title) {
        const oldTitle = existing.title.trim();
        const newTitle = body.title.trim();
        if (oldTitle) await resyncWikiLinksForTitle(client, userId, oldTitle);
        if (newTitle) await resyncWikiLinksForTitle(client, userId, newTitle);
      }

      return {
        id: res.rows[0].id,
        notebookId: nextNotebookId,
        folder: resolvedFolder,
        updatedAt: new Date(res.rows[0].updated_at).getTime(),
      };
    });

    publishWorkspaceEvent(userId, {
      resource: 'note',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });
    return NextResponse.json(updated);
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await getCurrentUserId();
    assertSameOrigin(req);
    const noteId = parseUuidParam((await context.params).id);

    // Deleting moves the note into Trash (30-day retention) so a wrong
    // deletion can always be restored with its transcript, snapshots and files.
    const trashed = await withTransaction(async (client) => {
      return moveNoteToTrash(client, userId, noteId, 'user');
    });

    publishWorkspaceEvent(userId, {
      resource: 'note',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });
    return NextResponse.json({ ok: true, trashed: true, trash: trashed.summary });
  } catch (err) {
    return apiError(err);
  }
}
