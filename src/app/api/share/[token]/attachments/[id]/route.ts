import { ensureDatabaseReady, getPool } from '@/lib/db';
import { apiError, isUuid, NotFoundError } from '@/lib/api';
import { isSafeInlineMime, sanitizeFilename } from '@/lib/attachments';
import { enforceRateLimitAsync } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * GET /api/share/<token>/attachments/<id>
 *
 * Public attachment endpoint for shared notes: serves an attachment only when
 * it belongs to a note that is currently shared under this token (not
 * archived, not private, not expired). Mirrors the security headers of the
 * authenticated /api/attachments/[id] route.
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ token: string; id: string }> }
) {
  try {
    await enforceRateLimitAsync(req, 'share-attachment', { max: 240, windowMs: 60_000 });

    const { token, id: attachmentId } = await context.params;
    if (!SHARE_TOKEN_RE.test(token) || !isUuid(attachmentId)) {
      throw new NotFoundError('Attachment not found.');
    }

    await ensureDatabaseReady();
    const res = await getPool().query<{
      filename: string;
      mime_type: string;
      data: Buffer;
    }>(
      `SELECT a.filename, a.mime_type, a.data
       FROM attachments a
       JOIN notes n ON n.id = a.note_id
       LEFT JOIN users u ON u.id = n.user_id
       WHERE a.id = $1
         AND n.share_token = $2
         AND n.is_archived = false
         AND n.is_private = false
         AND (n.share_expires_at IS NULL OR n.share_expires_at > now())
         AND u.disabled_at IS NULL
         AND NOT COALESCE(('sharing' = ANY(u.disabled_services)), false)
       LIMIT 1`,
      [attachmentId.trim().toLowerCase(), token]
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
        // Share links can be revoked; keep caching short and private to the viewer.
        'Cache-Control': 'private, max-age=300',
        'Content-Type': contentType,
        'Content-Disposition': `${disposition}; filename="${encodeURIComponent(filename)}"`,
        'Content-Length': String(data.length),
      },
    });
  } catch (err) {
    return apiError(err);
  }
}
