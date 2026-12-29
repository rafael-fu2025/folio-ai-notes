import { NextResponse } from 'next/server';
import {
  NotFoundError,
  PayloadTooLargeError,
  ValidationError,
  apiError,
  assertSameOrigin,
  parseUuidParam,
  readFormDataWithLimit,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { assertNoteOwned } from '@/lib/ownership';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // 25MB

const ALLOWED_AUDIO_TYPES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/m4a',
  'audio/x-m4a',
]);

function parseRangeHeader(
  header: string,
  length: number
): { start: number; end: number } | null {
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return null;
  const spec = trimmed.slice('bytes='.length).trim();
  if (!spec || spec.includes(',')) return null;
  const match = spec.match(/^(\d*)-(\d*)$/);
  if (!match) return null;
  const startStr = match[1];
  const endStr = match[2];
  if (!startStr && !endStr) return null;
  if (length <= 0) return null;

  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return null;
    const start = Math.max(0, length - suffix);
    return { start, end: length - 1 };
  }

  const start = Number(startStr);
  if (!Number.isInteger(start) || start < 0 || start >= length) return null;

  let end: number;
  if (endStr) {
    const parsedEnd = Number(endStr);
    if (!Number.isInteger(parsedEnd) || parsedEnd < 0) return null;
    end = Math.min(parsedEnd, length - 1);
    if (end < start) return null;
  } else {
    end = length - 1;
  }
  return { start, end };
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const noteId = parseUuidParam((await context.params).id, 'id');

    await ensureDatabaseReady();
    const res = await getPool().query<{
      mime_type: string;
      data: Buffer;
      duration_ms: number | null;
      created_at: Date;
    }>(
      `SELECT mime_type, data, duration_ms, created_at
       FROM audio_recordings
       WHERE note_id = $1 AND user_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [noteId, user.id]
    );

    const row = res.rows[0];
    if (!row) {
      throw new NotFoundError('No audio recording found.');
    }

    const rawMime = (row.mime_type || '').split(';')[0].trim().toLowerCase();
    const contentType = rawMime.startsWith('audio/') ? rawMime : 'application/octet-stream';
    const data = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
    const total = data.length;

    const rangeHeader = req.headers.get('range');
    if (rangeHeader) {
      const range = parseRangeHeader(rangeHeader, total);
      if (!range) {
        return NextResponse.json(
          { error: 'Requested range not satisfiable.' },
          {
            status: 416,
            headers: {
              'Content-Range': `bytes */${total}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-store',
            },
          }
        );
      }
      const slice = data.subarray(range.start, range.end + 1);
      return new Response(new Uint8Array(slice), {
        status: 206,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${range.start}-${range.end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        },
      });
    }

    return new Response(new Uint8Array(data), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(total),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireServiceUser('transcription');
    assertSameOrigin(req);
    await enforceRateLimitKeyAsync(`notes:audio:user:${user.id}`, { max: 20, windowMs: 60_000 });
    const noteId = parseUuidParam((await context.params).id, 'id');

    await ensureDatabaseReady();
    await assertNoteOwned(getPool(), user.id, noteId);

    const formData = await readFormDataWithLimit(req, MAX_AUDIO_BYTES);

    const audio = formData.get('audio');
    const durationRaw = formData.get('durationMs');

    if (!(audio instanceof Blob)) {
      throw new ValidationError('No audio blob provided.');
    }
    if (audio.size === 0) {
      throw new ValidationError('Audio file is empty.');
    }
    if (audio.size > MAX_AUDIO_BYTES) {
      throw new PayloadTooLargeError('Audio file exceeds 25 MB.');
    }

    const mime = (audio.type || '').split(';')[0].trim().toLowerCase();
    if (!mime.startsWith('audio/') || !ALLOWED_AUDIO_TYPES.has(mime)) {
      throw new ValidationError('Unsupported audio format.');
    }

    const buf = Buffer.from(await audio.arrayBuffer());
    if (buf.length === 0) {
      throw new ValidationError('Audio file is empty.');
    }
    if (buf.length > MAX_AUDIO_BYTES) {
      throw new PayloadTooLargeError('Audio file exceeds 25 MB.');
    }

    let durationMs: number | null = null;
    if (typeof durationRaw === 'string' && durationRaw.trim()) {
      const parsed = Number(durationRaw);
      if (Number.isFinite(parsed) && parsed >= 0) {
        durationMs = Math.round(parsed);
      }
    }

    await getPool().query(
      `INSERT INTO audio_recordings (user_id, note_id, mime_type, data, duration_ms)
       VALUES ($1, $2, $3, $4, $5)`,
      [user.id, noteId, mime, buf, durationMs]
    );

    publishWorkspaceEvent(user.id, {
      resource: 'note',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({
      ok: true,
      hasAudio: true,
      url: `/api/notes/${noteId}/audio`,
    });
  } catch (err) {
    return apiError(err);
  }
}
