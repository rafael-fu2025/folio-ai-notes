import { NextResponse } from 'next/server';
import {
  NotFoundError,
  apiError,
  assertSameOrigin,
  parseUuidParam,
  readJson,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, withTransaction } from '@/lib/db';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { transcriptSegmentPatchSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function PATCH(
  req: Request,
  context: { params: { id: string; segmentId: string } }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam(context.params.id, 'id');
    const segmentId = parseUuidParam(context.params.segmentId, 'segmentId');
    const body = await readJson(req, transcriptSegmentPatchSchema, 64 * 1024);

    await ensureDatabaseReady();

    const segment = await withTransaction(async (client) => {
      const res = await client.query<{ id: string; speaker: string; text: string }>(
        `UPDATE transcript_segments
         SET speaker = COALESCE($1, speaker), text = COALESCE($2, text)
         WHERE id = $3 AND note_id = $4 AND user_id = $5
         RETURNING id, speaker, text`,
        [body.speaker ?? null, body.text ?? null, segmentId, noteId, user.id]
      );
      const row = res.rows[0];
      if (!row) {
        throw new NotFoundError('Segment not found.');
      }
      await client.query(
        `UPDATE notes SET updated_at = now() WHERE id = $1 AND user_id = $2`,
        [noteId, user.id]
      );
      return row;
    });

    publishWorkspaceEvent(user.id, {
      resource: 'transcript',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({ ok: true, segment });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(
  req: Request,
  context: { params: { id: string; segmentId: string } }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam(context.params.id, 'id');
    const segmentId = parseUuidParam(context.params.segmentId, 'segmentId');

    await ensureDatabaseReady();

    await withTransaction(async (client) => {
      const res = await client.query<{ id: string }>(
        `DELETE FROM transcript_segments
         WHERE id = $1 AND note_id = $2 AND user_id = $3
         RETURNING id`,
        [segmentId, noteId, user.id]
      );
      if (!res.rows[0]) {
        throw new NotFoundError('Segment not found.');
      }
      await client.query(
        `UPDATE notes SET updated_at = now() WHERE id = $1 AND user_id = $2`,
        [noteId, user.id]
      );
    });

    publishWorkspaceEvent(user.id, {
      resource: 'transcript',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
