import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export async function PATCH(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const body = (await req.json()) as { linkedNoteId?: string | null };
    await getPool().query(
      `UPDATE calendar_events SET linked_note_id = $1 WHERE id = $2 AND user_id = $3`,
      [body.linkedNoteId || null, context.params.id, userId]
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update event';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    await getPool().query(
      `DELETE FROM calendar_events WHERE id = $1 AND user_id = $2`,
      [context.params.id, userId]
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to delete event';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
