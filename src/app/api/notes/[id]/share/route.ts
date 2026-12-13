import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export async function POST(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    const pool = getPool();
    const noteId = context.params.id;

    const existing = await pool.query<{ is_private: boolean; share_token: string | null }>(
      `SELECT is_private, share_token FROM notes WHERE id = $1 AND user_id = $2`,
      [noteId, userId]
    );
    const row = existing.rows[0];
    if (!row) {
      return NextResponse.json({ error: 'Note not found.' }, { status: 404 });
    }
    if (row.is_private) {
      return NextResponse.json(
        { error: 'Unlock this privacy-locked note before creating a share link.' },
        { status: 400 }
      );
    }

    const token = row.share_token || crypto.randomBytes(12).toString('base64url');
    await pool.query(
      `UPDATE notes SET share_token = $1 WHERE id = $2 AND user_id = $3`,
      [token, noteId, userId]
    );

    return NextResponse.json({ shareToken: token, sharePath: `/share/${token}` });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create share link';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    await getPool().query(
      `UPDATE notes SET share_token = NULL WHERE id = $1 AND user_id = $2`,
      [context.params.id, userId]
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to revoke share link';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
