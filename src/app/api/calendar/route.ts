import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export const dynamic = 'force-dynamic';

function parseIcsDate(val: string): Date | null {
  const clean = val.trim();
  // YYYYMMDDTHHMMSSZ or YYYYMMDDTHHMMSS
  const dtMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (dtMatch) {
    const [, y, mo, d, h, mi, s, z] = dtMatch;
    return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${z ? 'Z' : ''}`);
  }
  const dMatch = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dMatch) {
    const [, y, mo, d] = dMatch;
    return new Date(`${y}-${mo}-${d}T09:00:00`);
  }
  const fallback = new Date(clean);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

function parseIcsEvents(icsText: string) {
  const unfolded = icsText.replace(/\r\n[ \t]/g, '').replace(/\r\n/g, '\n');
  const blocks = unfolded.split('BEGIN:VEVENT').slice(1);
  const events: Array<{
    title: string;
    startTime: Date;
    endTime: Date | null;
    location: string | null;
    description: string | null;
  }> = [];

  for (const block of blocks) {
    const endIdx = block.indexOf('END:VEVENT');
    const body = endIdx >= 0 ? block.slice(0, endIdx) : block;
    let title = 'Untitled Event';
    let startTime: Date | null = null;
    let endTime: Date | null = null;
    let location: string | null = null;
    let description: string | null = null;

    for (const line of body.split('\n')) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const keyPart = line.slice(0, colonIdx).toUpperCase();
      const val = line
        .slice(colonIdx + 1)
        .replace(/\\n/g, '\n')
        .replace(/\\,/g, ',')
        .trim();
      if (!val) continue;

      if (keyPart === 'SUMMARY') title = val;
      else if (keyPart.startsWith('DTSTART')) startTime = parseIcsDate(val);
      else if (keyPart.startsWith('DTEND')) endTime = parseIcsDate(val);
      else if (keyPart === 'LOCATION') location = val;
      else if (keyPart === 'DESCRIPTION') description = val.slice(0, 1000);
    }

    if (startTime) {
      events.push({ title, startTime, endTime, location, description });
    }
  }
  return events;
}

export async function GET() {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const res = await getPool().query<{
      id: string;
      title: string;
      start_time: Date;
      end_time: Date | null;
      location: string | null;
      description: string | null;
      linked_note_id: string | null;
    }>(
      `SELECT id, title, start_time, end_time, location, description, linked_note_id
       FROM calendar_events
       WHERE user_id = $1
       ORDER BY start_time ASC`,
      [userId]
    );
    return NextResponse.json({
      events: res.rows.map((r) => ({
        id: r.id,
        title: r.title,
        startTime: new Date(r.start_time).getTime(),
        endTime: r.end_time ? new Date(r.end_time).getTime() : null,
        location: r.location,
        description: r.description,
        linkedNoteId: r.linked_note_id,
      })),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to load calendar events';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const body = (await req.json()) as {
      icsText?: string;
      title?: string;
      startTime?: string | number;
      endTime?: string | number | null;
      location?: string;
      description?: string;
    };

    const pool = getPool();

    if (body.icsText) {
      const parsed = parseIcsEvents(body.icsText);
      if (parsed.length === 0) {
        return NextResponse.json({ error: 'No calendar events found in ICS file.' }, { status: 400 });
      }
      const created = [];
      for (const ev of parsed.slice(0, 200)) {
        const res = await pool.query<{ id: string }>(
          `INSERT INTO calendar_events (user_id, title, start_time, end_time, location, description)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [
            userId,
            ev.title,
            ev.startTime.toISOString(),
            ev.endTime ? ev.endTime.toISOString() : null,
            ev.location,
            ev.description,
          ]
        );
        created.push({
          id: res.rows[0].id,
          title: ev.title,
          startTime: ev.startTime.getTime(),
          endTime: ev.endTime ? ev.endTime.getTime() : null,
          location: ev.location,
          description: ev.description,
          linkedNoteId: null,
        });
      }
      return NextResponse.json({ ok: true, events: created }, { status: 201 });
    }

    const title = (body.title || '').trim();
    const start = body.startTime ? new Date(body.startTime) : null;
    if (!title || !start || Number.isNaN(start.getTime())) {
      return NextResponse.json({ error: 'Title and valid start time are required.' }, { status: 400 });
    }
    const end = body.endTime ? new Date(body.endTime) : null;

    const res = await pool.query<{ id: string }>(
      `INSERT INTO calendar_events (user_id, title, start_time, end_time, location, description)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        userId,
        title,
        start.toISOString(),
        end && !Number.isNaN(end.getTime()) ? end.toISOString() : null,
        body.location?.trim() || null,
        body.description?.trim() || null,
      ]
    );

    return NextResponse.json(
      {
        ok: true,
        event: {
          id: res.rows[0].id,
          title,
          startTime: start.getTime(),
          endTime: end && !Number.isNaN(end.getTime()) ? end.getTime() : null,
          location: body.location?.trim() || null,
          description: body.description?.trim() || null,
          linkedNoteId: null,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save calendar event';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
