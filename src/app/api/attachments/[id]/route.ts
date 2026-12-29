import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import {
  apiError,
  assertSameOrigin,
  NotFoundError,
  parseUuidParam,
} from '@/lib/api';
import { isSafeInlineMime, sanitizeFilename } from '@/lib/attachments';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const userId = user.id;
    const attachmentId = parseUuidParam((await context.params).id);
    await ensureDatabaseReady();

    const res = await getPool().query<{
      filename: string;
      mime_type: string;
      data: Buffer;
    }>(
      `SELECT filename, mime_type, data FROM attachments WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [attachmentId, userId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new NotFoundError('Attachment not found.');
    }

    const filename = sanitizeFilename(row.filename);
    const rawMime = (row.mime_type || '').split(';')[0].trim().toLowerCase();
    const inline = isSafeInlineMime(rawMime);
    const contentType = inline ? rawMime : 'application/octet-stream';
    const disposition = inline ? 'inline' : 'attachment';
    const data = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);

    return new Response(new Uint8Array(data), {
      headers: {
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'private, max-age=3600',
        'Content-Type': contentType,
        'Content-Disposition': `${disposition}; filename="${encodeURIComponent(filename)}"`,
        'Content-Length': String(data.length),
      },
    });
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
    const userId = user.id;
    assertSameOrigin(req);
    const attachmentId = parseUuidParam((await context.params).id);

    await withTransaction(async (client) => {
      const res = await client.query<{ id: string }>(
        `DELETE FROM attachments WHERE id = $1 AND user_id = $2 RETURNING id`,
        [attachmentId, userId]
      );
      if (!res.rows[0]) {
        throw new NotFoundError('Attachment not found.');
      }
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
