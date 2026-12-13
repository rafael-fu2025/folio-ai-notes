import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export const dynamic = 'force-dynamic';

const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // 25MB

export async function GET(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const res = await getPool().query<{
      mime_type: string;
      data: Buffer;
    }>(
      `SELECT mime_type, data
       FROM audio_recordings
       WHERE note_id = $1 AND user_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [context.params.id, userId]
    );

    const row = res.rows[0];
    if (!row) {
      return NextResponse.json({ error: 'No audio recording found.' }, { status: 404 });
    }

    return new Response(new Uint8Array(row.data), {
      headers: {
        'Content-Type': row.mime_type || 'audio/webm',
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'bytes',
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to load audio recording';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const formData = await req.formData();
    const audio = formData.get('audio');
    const durationRaw = formData.get('durationMs');

    if (!(audio instanceof Blob)) {
      return NextResponse.json({ error: 'No audio blob provided.' }, { status: 400 });
    }

    const buf = Buffer.from(await audio.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_AUDIO_BYTES) {
      return NextResponse.json({ error: 'Audio file is empty or exceeds 25 MB.' }, { status: 400 });
    }

    const durationMs =
      typeof durationRaw === 'string' && Number.isFinite(Number(durationRaw))
        ? Math.max(0, Math.round(Number(durationRaw)))
        : null;

    await getPool().query(
      `INSERT INTO audio_recordings (user_id, note_id, mime_type, data, duration_ms)
       VALUES ($1, $2, $3, $4, $5)`,
      [userId, context.params.id, audio.type || 'audio/webm', buf, durationMs]
    );

    return NextResponse.json({ ok: true, hasAudio: true, url: `/api/notes/${context.params.id}/audio` });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save audio recording';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
