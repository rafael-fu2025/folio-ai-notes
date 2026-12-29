import { NextResponse } from 'next/server';
import { ensureDatabaseReady, withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, parseUuidParam } from '@/lib/api';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { restoreTrashNote } from '@/lib/noteTrash';
import { assertNoteCapacity } from '@/lib/tierGuards';

export const dynamic = 'force-dynamic';

/** Restore a trashed note back into the workspace. */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const trashId = parseUuidParam((await context.params).id, 'id');
    await ensureDatabaseReady();

    const restored = await withTransaction(async (client) => {
      await assertNoteCapacity(client, user);
      return restoreTrashNote(client, user.id, trashId);
    });

    publishWorkspaceEvent(user.id, { resource: 'note', id: restored.note.id });
    return NextResponse.json({ ok: true, note: restored.note });
  } catch (err) {
    return apiError(err);
  }
}
