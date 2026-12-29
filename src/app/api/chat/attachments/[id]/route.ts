import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import {
  apiError,
  assertSameOrigin,
  NotFoundError,
  parseUuidParam,
} from '@/lib/api';
import { isSafeInlineMime, sanitizeFilename } from '@/lib/attachments';
import {
  deleteChatAttachmentRecord,
  getOwnedChatAttachment,
} from '@/lib/chatAttachmentStore';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function toSafeImageMime(mime: string): string {
  const clean = (mime || '').split(';')[0].trim().toLowerCase();
  return isSafeInlineMime(clean) ? clean : 'application/octet-stream';
}

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const attachmentId = parseUuidParam((await context.params).id);
    const row = await getOwnedChatAttachment(user.id, attachmentId);
    if (!row) {
      throw new NotFoundError('Attachment not found.');
    }

    const filename = sanitizeFilename(row.filename);
    const inlineMime = toSafeImageMime(row.mimeType);
    const inline = inlineMime !== 'application/octet-stream';
    const contentType = inline ? inlineMime : 'application/octet-stream';
    const disposition = inline ? 'inline' : 'attachment';

    return new Response(new Uint8Array(row.data), {
      headers: {
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'private, max-age=3600',
        'Content-Type': contentType,
        'Content-Disposition': `${disposition}; filename="${encodeURIComponent(filename)}"`,
        'Content-Length': String(row.data.length),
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
    assertSameOrigin(req);
    const attachmentId = parseUuidParam((await context.params).id);
    const deleted = await deleteChatAttachmentRecord(user.id, attachmentId);
    if (!deleted) {
      throw new NotFoundError('Attachment not found.');
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
