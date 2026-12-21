import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  ValidationError,
  apiError,
  assertSameOrigin,
  parseUuidParam,
  requireContentLength,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { assertNoteOwned, getOwnedNote } from '@/lib/ownership';
import { publishWorkspaceEvent } from '@/lib/realtime';

export const dynamic = 'force-dynamic';

const snapshotCreateSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

interface SnapshotRow {
  id: string;
  reason: string;
  title: string;
  content_md: string;
  created_at: Date;
  metadata: Record<string, unknown> | null;
}

function mapSnapshot(row: SnapshotRow) {
  return {
    id: row.id,
    reason: row.reason,
    savedAt: new Date(row.created_at).getTime(),
    title: row.title,
    content: row.content_md,
    metadata: row.metadata ?? null,
  };
}

export async function GET(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    const user = await requireUser();
    const noteId = parseUuidParam(context.params.id, 'id');

    await ensureDatabaseReady();
    const pool = getPool();
    await assertNoteOwned(pool, user.id, noteId);

    const res = await pool.query<SnapshotRow>(
      `SELECT id, reason, title, content_md, created_at, metadata
       FROM note_snapshots
       WHERE note_id = $1 AND user_id = $2
       ORDER BY created_at DESC`,
      [noteId, user.id]
    );

    return NextResponse.json({ snapshots: res.rows.map(mapSnapshot) });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam(context.params.id, 'id');

    requireContentLength(req, 16 * 1024);
    const rawText = await req.text();
    let reason = 'Manual snapshot';
    if (rawText.trim()) {
      let parsedRaw: unknown;
      try {
        parsedRaw = JSON.parse(rawText);
      } catch {
        throw new ValidationError('Request body must be valid JSON.');
      }
      const result = snapshotCreateSchema.safeParse(parsedRaw ?? {});
      if (!result.success) {
        const issue = result.error.issues[0];
        throw new ValidationError(issue ? issue.message : 'Invalid request.');
      }
      const provided = result.data.reason?.trim();
      if (provided) reason = provided;
    }

    await ensureDatabaseReady();
    const pool = getPool();
    const note = await getOwnedNote(pool, user.id, noteId);

    const metadata = {
      type: note.note_type,
      notebookId: note.notebook_id,
      tags: note.tags,
      properties: note.properties,
      pinned: note.is_pinned,
      archived: note.is_archived,
    };

    const snapRes = await pool.query<SnapshotRow>(
      `INSERT INTO note_snapshots (user_id, note_id, reason, title, content_md, metadata)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id, reason, title, content_md, created_at, metadata`,
      [user.id, noteId, reason, note.title, note.content_md, JSON.stringify(metadata)]
    );

    const row = snapRes.rows[0];
    publishWorkspaceEvent(user.id, {
      resource: 'note',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json(
      {
        id: row.id,
        reason: row.reason,
        savedAt: new Date(row.created_at).getTime(),
        title: row.title,
        content: row.content_md,
        metadata: row.metadata ?? metadata,
      },
      { status: 201 }
    );
  } catch (err) {
    return apiError(err);
  }
}
