import { NextResponse } from 'next/server';
import { ensureDatabaseReady, withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, NotFoundError, parseUuidParam } from '@/lib/api';
import { publishWorkspaceEvent } from '@/lib/realtime';

export const dynamic = 'force-dynamic';

/** Permanently delete one trashed note (cannot be undone). */
export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const trashId = parseUuidParam((await context.params).id, 'id');
    await ensureDatabaseReady();
    const removed = await withTransaction(async (client) => {
      const res = await client.query<{ id: string }>(
        `DELETE FROM note_trash WHERE id = $1 AND user_id = $2 RETURNING id`,
        [trashId, user.id]
      );
      if (!res.rows[0]) throw new NotFoundError('Trashed note not found.');
      return res.rows[0].id;
    });
    publishWorkspaceEvent(user.id, { resource: 'workspace' });
    return NextResponse.json({ ok: true, id: removed });
  } catch (err) {
    return apiError(err);
  }
}
