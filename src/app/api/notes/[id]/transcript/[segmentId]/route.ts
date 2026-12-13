import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export async function PATCH(
  req: Request,
  context: { params: { id: string; segmentId: string } }
) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const body = (await req.json()) as { speaker?: string; text?: string };

    const fields: string[] = [];
    const params: unknown[] = [];
    let idx = 1;

    if (typeof body.speaker === 'string' && body.speaker.trim()) {
      fields.push(`speaker = $${idx++}`);
      params.push(body.speaker.trim());
    }
    if (typeof body.text === 'string' && body.text.trim()) {
      fields.push(`text = $${idx++}`);
      params.push(body.text.trim());
    }

    if (fields.length === 0) {
      return NextResponse.json({ error: 'Nothing to update.' }, { status: 400 });
    }

    params.push(context.params.segmentId, context.params.id, userId);
    const res = await getPool().query(
      `UPDATE transcript_segments
       SET ${fields.join(', ')}
       WHERE id = $${idx++} AND note_id = $${idx++} AND user_id = $${idx}
       RETURNING id, speaker, text`,
      params
    );
    if (!res.rows[0]) {
      return NextResponse.json({ error: 'Segment not found.' }, { status: 404 });
    }
    return NextResponse.json({ ok: true, segment: res.rows[0] });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update segment';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  context: { params: { id: string; segmentId: string } }
) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    await getPool().query(
      `DELETE FROM transcript_segments WHERE id = $1 AND note_id = $2 AND user_id = $3`,
      [context.params.segmentId, context.params.id, userId]
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to delete segment';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
