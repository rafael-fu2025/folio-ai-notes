import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  NotFoundError,
  ValidationError,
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
  title: z.string().trim().min(1, 'Event title is required.').max(300).optional(),
  startTime: z.string().min(1).max(100).optional(),
  endTime: z.string().max(100).nullable().optional(),
  location: z.string().max(300).nullable().optional(),
  description: z.string().max(5000).nullable().optional(),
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
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const eventId = parseUuidParam((await context.params).id, 'id');
    const body = await readJson(req, calendarPatchSchema, 16 * 1024);

    await ensureDatabaseReady();
    const pool = getPool();

    const existingRes = await pool.query<CalendarEventRow>(
      `SELECT id, title, start_time, end_time, location, description, linked_note_id
       FROM calendar_events
       WHERE id = $1 AND user_id = $2`,
      [eventId, user.id]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new NotFoundError('Event not found.');
    }

    let nextTitle = existing.title;
    if (body.title !== undefined) nextTitle = body.title;

    let nextStart = new Date(existing.start_time);
    if (body.startTime !== undefined) {
      const parsedStart = new Date(body.startTime);
      if (Number.isNaN(parsedStart.getTime())) {
        throw new ValidationError('startTime must be a valid date.');
      }
      nextStart = parsedStart;
    }

    let nextEnd: Date | null = existing.end_time ? new Date(existing.end_time) : null;
    if (body.endTime !== undefined) {
      if (body.endTime === null || body.endTime.trim() === '') {
        nextEnd = null;
      } else {
        const parsedEnd = new Date(body.endTime);
        if (Number.isNaN(parsedEnd.getTime())) {
          throw new ValidationError('endTime must be a valid date.');
        }
        nextEnd = parsedEnd;
      }
    }
    if (nextEnd && nextEnd.getTime() < nextStart.getTime()) {
      throw new ValidationError('endTime must be after startTime.');
    }

    let nextLocation = existing.location;
    if (body.location !== undefined) {
      nextLocation = body.location ? body.location.trim() || null : null;
    }

    let nextDescription = existing.description;
    if (body.description !== undefined) {
      nextDescription = body.description ? body.description.trim() || null : null;
    }

    let nextLinkedNoteId = existing.linked_note_id;
    if (body.linkedNoteId !== undefined) {
      nextLinkedNoteId = body.linkedNoteId ?? null;
      if (nextLinkedNoteId !== null) {
        // Throws 404 when the note is missing or belongs to another user.
        await assertNoteOwnedOrNull(pool, user.id, nextLinkedNoteId);
      }
    }

    const res = await pool.query<CalendarEventRow>(
      `UPDATE calendar_events
       SET title = $1, start_time = $2, end_time = $3, location = $4, description = $5, linked_note_id = $6
       WHERE id = $7 AND user_id = $8
       RETURNING id, title, start_time, end_time, location, description, linked_note_id`,
      [
        nextTitle,
        nextStart,
        nextEnd,
        nextLocation,
        nextDescription,
        nextLinkedNoteId,
        eventId,
        user.id,
      ]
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
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const eventId = parseUuidParam((await context.params).id, 'id');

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
