import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { syncNoteDerivedTables } from '@/lib/workspaceRepo';

export async function POST(
  _req: Request,
  context: { params: { id: string; snapshotId: string } }
) {
  try {
    const userId = await getCurrentUserId();
    const { id: noteId, snapshotId } = context.params;

    const restored = await withTransaction(async (client) => {
      const snapRes = await client.query<{ title: string; content_md: string }>(
        `SELECT title, content_md FROM note_snapshots
         WHERE id = $1 AND note_id = $2 AND user_id = $3`,
        [snapshotId, noteId, userId]
      );
      const snap = snapRes.rows[0];
      if (!snap) return null;

      const upd = await client.query<{ updated_at: Date }>(
        `UPDATE notes SET title = $1, content_md = $2, updated_at = now()
         WHERE id = $3 AND user_id = $4
         RETURNING updated_at`,
        [snap.title, snap.content_md, noteId, userId]
      );
      if (!upd.rows[0]) return null;

      await syncNoteDerivedTables(client, noteId, snap.content_md);

      return {
        title: snap.title,
        content: snap.content_md,
        updatedAt: new Date(upd.rows[0].updated_at).getTime(),
      };
    });

    if (!restored) {
      return NextResponse.json({ error: 'Snapshot not found.' }, { status: 404 });
    }
    return NextResponse.json(restored);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to restore snapshot';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
