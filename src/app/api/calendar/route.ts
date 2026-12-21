import { NextResponse } from 'next/server';
import { ValidationError, apiError, assertSameOrigin, readJson } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { calendarCreateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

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

function parseIcsDate(value: string, params: Record<string, string>): Date | null {
  const clean = value.trim();
  const isDateOnly = params.VALUE === 'DATE' || /^\d{8}$/.test(clean);
  if (isDateOnly) {
    const match = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!match) return null;
    const [, y, mo, d] = match;
    const date = new Date(Number(y), Number(mo) - 1, Number(d), 9, 0, 0);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  const dtMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i);
  if (dtMatch) {
    const [, y, mo, d, h, mi, s, z] = dtMatch;
    const year = Number(y);
    const month = Number(mo) - 1;
    const day = Number(d);
    const hour = Number(h);
    const minute = Number(mi);
    const second = s ? Number(s) : 0;
    const tzid = (params.TZID || '').toUpperCase();
    const useUtc = Boolean(z) || tzid === 'UTC' || tzid === 'GMT' || tzid === 'Z';
    const date = useUtc
      ? new Date(Date.UTC(year, month, day, hour, minute, second))
      : new Date(year, month, day, hour, minute, second);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  const fallback = new Date(clean);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

function parseIcsDuration(value: string): number | null {
  const match = value
    .trim()
    .match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!match) return null;
  const weeks = Number(match[1] || 0);
  const days = Number(match[2] || 0);
  const hours = Number(match[3] || 0);
  const minutes = Number(match[4] || 0);
  const seconds = Number(match[5] || 0);
  if (![weeks, days, hours, minutes, seconds].every((n) => Number.isFinite(n))) return null;
  const totalSeconds = (((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 + seconds;
  return totalSeconds >= 0 ? totalSeconds * 1000 : null;
}

function parsePropertyLine(
  line: string
): { name: string; params: Record<string, string>; value: string } | null {
  const colonIdx = line.indexOf(':');
  if (colonIdx <= 0) return null;
  const head = line.slice(0, colonIdx);
  const value = line.slice(colonIdx + 1);
  const parts = head.split(';');
  const name = (parts[0] || '').trim().toUpperCase();
  if (!name) return null;
  const params: Record<string, string> = {};
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    const eq = part.indexOf('=');
    if (eq > 0) {
      const key = part.slice(0, eq).trim().toUpperCase();
      const val = part
        .slice(eq + 1)
        .trim()
        .replace(/^"|"$/g, '');
      params[key] = val;
    }
  }
  return { name, params, value };
}

function unescapeIcsText(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch));
}

interface ParsedIcsEvent {
  title: string;
  startTime: Date;
  endTime: Date | null;
  location: string | null;
  description: string | null;
}

function parseIcsEvents(icsText: string): ParsedIcsEvent[] {
  const unfolded = icsText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '');

  const blocks = unfolded.split(/BEGIN:VEVENT/i).slice(1);
  const events: ParsedIcsEvent[] = [];
  const seenUids = new Set<string>();

  for (const block of blocks) {
    const endIdx = block.search(/END:VEVENT/i);
    const body = endIdx >= 0 ? block.slice(0, endIdx) : block;

    let title = '';
    let startTime: Date | null = null;
    let endTime: Date | null = null;
    let durationMs: number | null = null;
    let location: string | null = null;
    let description: string | null = null;
    let uid: string | null = null;

    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const prop = parsePropertyLine(line);
      if (!prop) continue;

      if (prop.name === 'SUMMARY') {
        title = unescapeIcsText(prop.value);
      } else if (prop.name === 'DTSTART') {
        startTime = parseIcsDate(prop.value, prop.params);
      } else if (prop.name === 'DTEND') {
        endTime = parseIcsDate(prop.value, prop.params);
      } else if (prop.name === 'DURATION') {
        durationMs = parseIcsDuration(prop.value);
      } else if (prop.name === 'LOCATION') {
        location = unescapeIcsText(prop.value).slice(0, 300) || null;
      } else if (prop.name === 'DESCRIPTION') {
        description = unescapeIcsText(prop.value).slice(0, 1000) || null;
      } else if (prop.name === 'UID') {
        uid = prop.value.trim() || null;
      }
    }

    if (!startTime) continue;
    if (!endTime && durationMs !== null && durationMs > 0) {
      endTime = new Date(startTime.getTime() + durationMs);
    }
    if (uid) {
      if (seenUids.has(uid)) continue;
      seenUids.add(uid);
    }

    events.push({
      title: (title.trim() || 'Untitled Event').slice(0, 300),
      startTime,
      endTime,
      location,
      description,
    });
  }

  return events;
}

export async function GET() {
  try {
    const user = await requireUser();
    await ensureDatabaseReady();
    const res = await getPool().query<CalendarEventRow>(
      `SELECT id, title, start_time, end_time, location, description, linked_note_id
       FROM calendar_events
       WHERE user_id = $1
       ORDER BY start_time ASC`,
      [user.id]
    );
    return NextResponse.json({ events: res.rows.map(mapCalendarEvent) });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    await ensureDatabaseReady();

    const body = await readJson(req, calendarCreateSchema, 2 * 1024 * 1024);
    const clientId = req.headers.get('x-folio-client-id');

    if ('icsText' in body) {
      const parsed = parseIcsEvents(body.icsText).slice(0, 200);
      if (parsed.length === 0) {
        throw new ValidationError('No calendar events found in ICS file.');
      }

      const created = await withTransaction(async (client) => {
        const out = [];
        for (const ev of parsed) {
          const res = await client.query<{ id: string }>(
            `INSERT INTO calendar_events (user_id, title, start_time, end_time, location, description)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id`,
            [
              user.id,
              ev.title,
              ev.startTime.toISOString(),
              ev.endTime ? ev.endTime.toISOString() : null,
              ev.location,
              ev.description,
            ]
          );
          out.push({
            id: res.rows[0].id,
            title: ev.title,
            startTime: ev.startTime.getTime(),
            endTime: ev.endTime ? ev.endTime.getTime() : null,
            location: ev.location,
            description: ev.description,
            linkedNoteId: null,
          });
        }
        return out;
      });

      publishWorkspaceEvent(user.id, { resource: 'calendar', clientId });
      return NextResponse.json({ ok: true, events: created }, { status: 201 });
    }

    const title = body.title.trim();
    const start = new Date(body.startTime);
    if (Number.isNaN(start.getTime())) {
      throw new ValidationError('startTime must be a valid date.');
    }

    let end: Date | null = null;
    if (body.endTime !== undefined && body.endTime !== null && body.endTime !== '') {
      const parsedEnd = new Date(body.endTime);
      if (Number.isNaN(parsedEnd.getTime())) {
        throw new ValidationError('endTime must be a valid date.');
      }
      end = parsedEnd;
    }

    const location = body.location?.trim() || null;
    const description = body.description?.trim() || null;

    const res = await getPool().query<{ id: string }>(
      `INSERT INTO calendar_events (user_id, title, start_time, end_time, location, description)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        user.id,
        title,
        start.toISOString(),
        end ? end.toISOString() : null,
        location,
        description,
      ]
    );

    const event = {
      id: res.rows[0].id,
      title,
      startTime: start.getTime(),
      endTime: end ? end.getTime() : null,
      location,
      description,
      linkedNoteId: null,
    };

    publishWorkspaceEvent(user.id, { resource: 'calendar', id: event.id, clientId });
    return NextResponse.json({ ok: true, event }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
