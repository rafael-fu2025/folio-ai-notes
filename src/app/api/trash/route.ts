import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin } from '@/lib/api';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { listTrashSummaries, purgeExpiredTrash } from '@/lib/noteTrash';

export const dynamic = 'force-dynamic';

/** List the signed-in user's trashed notes (most recently deleted first). */
export async function GET() {
  try {
    const user = await requireUser();
    await ensureDatabaseReady();
    const trash = await listTrashSummaries(getPool(), user.id);
    return NextResponse.json({ trash });
  } catch (err) {
    return apiError(err);
  }
}

/** Permanently delete every trashed note for the signed-in user. */
export async function DELETE(req: Request) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    await ensureDatabaseReady();
    await withTransaction(async (client) => {
      await purgeExpiredTrash(client, user.id);
      await client.query(`DELETE FROM note_trash WHERE user_id = $1`, [user.id]);
    });
    publishWorkspaceEvent(user.id, { resource: 'workspace' });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
