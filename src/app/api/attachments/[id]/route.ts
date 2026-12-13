import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const res = await getPool().query<{
      filename: string;
      mime_type: string;
      data: Buffer;
    }>(
      `SELECT filename, mime_type, data FROM attachments WHERE id = $1 AND user_id = $2`,
      [context.params.id, userId]
    );
    const row = res.rows[0];
    if (!row) {
      return NextResponse.json({ error: 'Attachment not found.' }, { status: 404 });
    }

    return new Response(new Uint8Array(row.data), {
      headers: {
        'Content-Type': row.mime_type || 'application/octet-stream',
        'Content-Disposition': `inline; filename="${encodeURIComponent(row.filename)}"`,
        'Cache-Control': 'private, max-age=31536000, immutable',
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to load attachment';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
