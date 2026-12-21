import { NextResponse } from 'next/server';
import { NotFoundError, apiError, assertSameOrigin, parseUuidParam } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { publishWorkspaceEvent } from '@/lib/realtime';

export const dynamic = 'force-dynamic';

export async function DELETE(
  req: Request,
  context: { params: { id: string; snapshotId: string } }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam(context.params.id, 'id');
    const snapshotId = parseUuidParam(context.params.snapshotId, 'snapshotId');

    await ensureDatabaseReady();
    const res = await getPool().query<{ id: string }>(
      `DELETE FROM note_snapshots
       WHERE id = $1 AND note_id = $2 AND user_id = $3
       RETURNING id`,
      [snapshotId, noteId, user.id]
    );
    if (!res.rows[0]) {
      throw new NotFoundError('Snapshot not found.');
    }

    publishWorkspaceEvent(user.id, {
      resource: 'note',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
