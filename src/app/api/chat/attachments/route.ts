import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, ValidationError } from '@/lib/api';
import {
  extractAttachmentContent,
  MAX_EXTRACTED_CHARS,
} from '@/lib/chatAttachmentExtract';
import { createChatAttachmentRecord } from '@/lib/chatAttachmentStore';
import { classifyFile, guessMimeType } from '@/lib/chatAttachments';
import { sanitizeFilename } from '@/lib/attachments';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Upload a chat attachment. Local-first: accepts every file type and size
 * without an allowlist; text is extracted best-effort for the model.
 */
export async function POST(req: Request) {
  try {
    const user = await requireServiceUser('ai');
    assertSameOrigin(req);

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      throw new ValidationError('Invalid multipart form data.');
    }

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
