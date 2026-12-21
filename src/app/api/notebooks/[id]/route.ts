import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { apiError, assertSameOrigin, NotFoundError, parseUuidParam } from '@/lib/api';

export const dynamic = 'force-dynamic';

export async function DELETE(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const user = await requireUser();
    const userId = user.id;
    assertSameOrigin(req);
    const notebookId = parseUuidParam(context.params.id);

    await withTransaction(async (client) => {
      const res = await client.query<{ id: string }>(
        `DELETE FROM notebooks WHERE id = $1 AND user_id = $2 RETURNING id`,
        [notebookId, userId]
      );
      if (!res.rows[0]) {
        throw new NotFoundError('Notebook not found.');
      }
    });

    publishWorkspaceEvent(userId, {
      resource: 'notebook',
      id: notebookId,
      clientId: req.headers.get('x-folio-client-id'),
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
