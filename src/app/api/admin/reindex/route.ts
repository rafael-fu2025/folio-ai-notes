import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { requireAdminUser } from '@/lib/auth';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { syncNoteChunks } from '@/lib/ai/rag';

export async function POST() {
  try {
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
    }

    await ensureDatabaseReady();
    const pool = getPool();
    const aiConfig = await getAiConfigFromDb();

    const notesRes = await pool.query<{
      id: string;
      user_id: string;
      title: string;
      content_md: string;
    }>(`SELECT id, user_id, title, content_md FROM notes WHERE is_archived = false AND is_private = false`);

    let chunksCreated = 0;

    for (const row of notesRes.rows) {
      const client = await pool.connect();
      try {
        const count = await syncNoteChunks(
          client,
          row.user_id,
          row.id,
          row.title,
          row.content_md,
          aiConfig
        );
        chunksCreated += count;
      } finally {
        client.release();
      }
    }

    const embRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM note_chunks WHERE embedding IS NOT NULL`
    );
    const embeddingsCreated = Number(embRes.rows[0]?.total || 0);

    return NextResponse.json({
      ok: true,
      notesIndexed: notesRes.rows.length,
      chunksCreated,
      embeddingsCreated,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to re-index workspaces';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
