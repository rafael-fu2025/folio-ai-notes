import { NextResponse } from 'next/server';
import { z } from 'zod';
import { NotFoundError, apiError, assertSameOrigin, parseUuidParam, readJson } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { publishWorkspaceEvent } from '@/lib/realtime';

export const dynamic = 'force-dynamic';

const patchSnapshotSchema = z.object({
  reason: z.string().trim().min(1).max(300),
});

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string; snapshotId: string }> }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam((await context.params).id, 'id');
    const snapshotId = parseUuidParam((await context.params).snapshotId, 'snapshotId');
    const { reason } = await readJson(req, patchSnapshotSchema);

    await ensureDatabaseReady();
    const res = await getPool().query<{ id: string; reason: string }>(
      `UPDATE note_snapshots
       SET reason = $1
       WHERE id = $2 AND note_id = $3 AND user_id = $4
       RETURNING id, reason`,
      [reason, snapshotId, noteId, user.id]
    );
    if (!res.rows[0]) {
      throw new NotFoundError('Snapshot not found.');
    }

    publishWorkspaceEvent(user.id, {
      resource: 'note',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({ id: res.rows[0].id, reason: res.rows[0].reason });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string; snapshotId: string }> }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam((await context.params).id, 'id');
    const snapshotId = parseUuidParam((await context.params).snapshotId, 'snapshotId');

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
