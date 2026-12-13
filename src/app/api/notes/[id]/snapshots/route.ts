import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export async function POST(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    const noteId = context.params.id;
    const { reason } = (await req.json()) as { reason?: string };

    const noteRes = await getPool().query<{ title: string; content_md: string }>(
      `SELECT title, content_md FROM notes WHERE id = $1 AND user_id = $2`,
      [noteId, userId]
    );
    const note = noteRes.rows[0];
    if (!note) {
      return NextResponse.json({ error: 'Note not found.' }, { status: 404 });
    }

    const snapRes = await getPool().query<{
      id: string;
      reason: string;
      title: string;
      content_md: string;
      created_at: Date;
    }>(
      `INSERT INTO note_snapshots (user_id, note_id, reason, title, content_md)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, reason, title, content_md, created_at`,
      [userId, noteId, (reason || 'Manual snapshot').trim(), note.title, note.content_md]
    );

    const row = snapRes.rows[0];
    return NextResponse.json(
      {
        id: row.id,
        reason: row.reason,
        savedAt: new Date(row.created_at).getTime(),
        title: row.title,
        content: row.content_md,
      },
      { status: 201 }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save snapshot';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
