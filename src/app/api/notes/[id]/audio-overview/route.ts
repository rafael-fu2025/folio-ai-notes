import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { apiError, NotFoundError, parseUuidParam } from '@/lib/api';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

/**
 * GET /api/notes/[id]/audio-overview
 *   → { overview: { script, voice, mimeType, hasAudio, generatedAt } | null }
 * GET /api/notes/[id]/audio-overview?audio=1
 *   → binary audio bytes for the saved Study Mode overview
 */
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireServiceUser('study');
    const noteId = parseUuidParam((await context.params).id);
    await ensureDatabaseReady();
    const pool = getPool();
    const wantsAudio = new URL(req.url).searchParams.get('audio') === '1';

    if (wantsAudio) {
      const metaRes = await pool.query<{ generated_at: Date; mime_type: string; has_audio: boolean }>(
        `SELECT o.generated_at, o.mime_type, (o.audio IS NOT NULL AND octet_length(o.audio) > 0) AS has_audio
         FROM note_audio_overviews o
         JOIN notes n ON n.id = o.note_id AND n.user_id = o.user_id
         WHERE o.note_id = $1 AND o.user_id = $2 AND n.is_private = false`,
        [noteId, user.id]
      );
      const meta = metaRes.rows[0];
      if (!meta || !meta.has_audio) {
        throw new NotFoundError('No saved audio for this note.');
      }
      const hasVersion = Boolean(new URL(req.url).searchParams.get('v'));
      const cacheControl = hasVersion ? 'private, max-age=86400' : 'private, no-cache';
      const etag = `"ao-${noteId}-${new Date(meta.generated_at).getTime()}"`;
      if (req.headers.get('if-none-match') === etag) {
        return new NextResponse(null, {
          status: 304,
          headers: {
            ETag: etag,
            'cache-control': cacheControl,
          },
        });
      }

      const res = await pool.query<{ audio: Buffer | null; mime_type: string }>(
        `SELECT o.audio, o.mime_type
         FROM note_audio_overviews o
         JOIN notes n ON n.id = o.note_id AND n.user_id = o.user_id
         WHERE o.note_id = $1 AND o.user_id = $2 AND n.is_private = false`,
        [noteId, user.id]
      );
      const row = res.rows[0];
      if (!row || !row.audio || row.audio.length === 0) {
        throw new NotFoundError('No saved audio for this note.');
      }
      return new NextResponse(new Uint8Array(row.audio), {
        status: 200,
        headers: {
          'content-type': row.mime_type || 'audio/wav',
          'content-length': String(row.audio.length),
          ETag: etag,
          'cache-control': cacheControl,
        },
      });
    }

    const res = await pool.query<{
      script: string;
      voice: string;
      mime_type: string;
      generated_at: Date;
      has_audio: boolean;
    }>(
      `SELECT o.script, o.voice, o.mime_type, o.generated_at, (o.audio IS NOT NULL) AS has_audio
       FROM note_audio_overviews o
       JOIN notes n ON n.id = o.note_id AND n.user_id = o.user_id
       WHERE o.note_id = $1 AND o.user_id = $2 AND n.is_private = false`,
      [noteId, user.id]
    );
    const row = res.rows[0];
    return NextResponse.json({
      overview: row
        ? {
            script: row.script,
            voice: row.voice || '',
            mimeType: row.mime_type || 'audio/wav',
            hasAudio: Boolean(row.has_audio),
            generatedAt: new Date(row.generated_at).getTime(),
          }
        : null,
    });
  } catch (err) {
    return apiError(err);
  }
}
