import { NextResponse } from 'next/server';
import {
  apiError,
  assertSameOrigin,
  PayloadTooLargeError,
  readFormDataWithLimit,
  ValidationError,
} from '@/lib/api';
import {
  extractAttachmentContent,
  MAX_EXTRACTED_CHARS,
} from '@/lib/chatAttachmentExtract';
import { createChatAttachmentRecord } from '@/lib/chatAttachmentStore';
import { classifyFile, guessMimeType } from '@/lib/chatAttachments';
import { sanitizeFilename } from '@/lib/attachments';
import { enforceRateLimitAsync, enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Default 20 MB per chat attachment (configurable via FOLIO_MAX_CHAT_ATTACHMENT_BYTES). */
const DEFAULT_MAX_CHAT_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const HARD_MAX_CHAT_ATTACHMENT_BYTES = 50 * 1024 * 1024;

function resolveMaxChatAttachmentBytes(): number {
  const raw = Number.parseInt(process.env.FOLIO_MAX_CHAT_ATTACHMENT_BYTES || '', 10);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_MAX_CHAT_ATTACHMENT_BYTES;
  return Math.min(raw, HARD_MAX_CHAT_ATTACHMENT_BYTES);
}

/**
 * Upload a chat attachment with bounded streaming size limits, per-user rate
 * limiting, and bomb-safe text extraction (F-06).
 */
export async function POST(req: Request) {
  try {
    const user = await requireServiceUser('ai');
    assertSameOrigin(req);
    await enforceRateLimitAsync(req, 'chat-attachments:ip', { max: 40, windowMs: 60_000 });
    await enforceRateLimitKeyAsync(`chat-attachments:user:${user.id}`, {
      max: 30,
      windowMs: 60_000,
    });

    const maxBytes = resolveMaxChatAttachmentBytes();
    const formData = await readFormDataWithLimit(req, maxBytes);

    const file = formData.get('file');
    if (!(file instanceof Blob)) {
      throw new ValidationError('No file uploaded.');
    }

    const rawName =
      typeof (file as File).name === 'string' && (file as File).name
        ? (file as File).name
        : 'attachment';
    const filename = sanitizeFilename(rawName);

    const arrayBuffer = await file.arrayBuffer();
    if (arrayBuffer.byteLength === 0) {
      throw new ValidationError('Uploaded file is empty.');
    }
    if (arrayBuffer.byteLength > maxBytes) {
      throw new PayloadTooLargeError(
        `Attachment exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB upload limit.`
      );
    }
    const buffer = Buffer.from(arrayBuffer);

    const providedMime = (file.type || '').split(';')[0].trim().toLowerCase();
    const mimeType = providedMime || guessMimeType(filename);
    const kind = classifyFile(filename, mimeType);

    const extracted = await extractAttachmentContent(filename, buffer, mimeType);
    const extractedText = extracted.text.slice(0, MAX_EXTRACTED_CHARS);

    const meta = await createChatAttachmentRecord(user.id, {
      filename,
      mimeType: extracted.mimeType || mimeType,
      sizeBytes: buffer.length,
      kind: extracted.kind || kind,
      extractedText,
      note: extracted.note || '',
      data: buffer,
    });

    return NextResponse.json(meta, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
