import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  NotFoundError,
  apiError,
  assertSameOrigin,
  parseUuidParam,
  readJson,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { assertNoteOwnedOrNull } from '@/lib/ownership';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { uuidSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const calendarPatchSchema = z.object({
  linkedNoteId: uuidSchema.nullable().optional(),
});

interface CalendarEventRow {
  id: string;
  title: string;
  start_time: Date;
  end_time: Date | null;
  location: string | null;
  description: string | null;
  linked_note_id: string | null;
}

function mapCalendarEvent(r: CalendarEventRow) {
  return {
    id: r.id,
    title: r.title,
    startTime: new Date(r.start_time).getTime(),
    endTime: r.end_time ? new Date(r.end_time).getTime() : null,
    location: r.location,
    description: r.description,
    linkedNoteId: r.linked_note_id,
  };
}

export async function PATCH(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const eventId = parseUuidParam(context.params.id, 'id');
    const body = await readJson(req, calendarPatchSchema, 16 * 1024);

    await ensureDatabaseReady();
    const pool = getPool();

    const linkedNoteId = body.linkedNoteId ?? null;
    if (linkedNoteId !== null) {
      // Throws 404 when the note is missing or belongs to another user.
      await assertNoteOwnedOrNull(pool, user.id, linkedNoteId);
    }

    const res = await pool.query<CalendarEventRow>(
      `UPDATE calendar_events
       SET linked_note_id = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, title, start_time, end_time, location, description, linked_note_id`,
      [linkedNoteId, eventId, user.id]
    );
    const row = res.rows[0];
    if (!row) {
      throw new NotFoundError('Event not found.');
    }

    publishWorkspaceEvent(user.id, {
      resource: 'calendar',
      id: eventId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({ ok: true, event: mapCalendarEvent(row) });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const eventId = parseUuidParam(context.params.id, 'id');

    await ensureDatabaseReady();
    const res = await getPool().query<{ id: string }>(
      `DELETE FROM calendar_events
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [eventId, user.id]
    );
    if (!res.rows[0]) {
      throw new NotFoundError('Event not found.');
    }

    publishWorkspaceEvent(user.id, {
      resource: 'calendar',
      id: eventId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
