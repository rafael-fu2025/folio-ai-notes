import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { assertNoteOwnedOrNull } from '@/lib/ownership';
import {
  apiError,
  assertSameOrigin,
  isUuid,
  PayloadTooLargeError,
  readFormDataWithLimit,
  ValidationError,
} from '@/lib/api';
import { enforceRateLimitAsync, enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import {
  detectAllowedMime,
  isSafeInlineMime,
  MAX_ATTACHMENT_BYTES,
  sanitizeFilename,
} from '@/lib/attachments';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const userId = user.id;
    assertSameOrigin(req);
    await enforceRateLimitAsync(req, 'attachments:ip', { max: 60, windowMs: 60_000 });
    await enforceRateLimitKeyAsync(`attachments:user:${userId}`, { max: 40, windowMs: 60_000 });

    const formData = await readFormDataWithLimit(req, MAX_ATTACHMENT_BYTES);

    const file = formData.get('file');
    if (!(file instanceof Blob)) {
      throw new ValidationError('No file uploaded.');
    }

    const noteIdRaw = formData.get('noteId');
    let noteId: string | null = null;
    if (typeof noteIdRaw === 'string' && noteIdRaw.trim()) {
      if (!isUuid(noteIdRaw)) {
        throw new ValidationError('noteId must be a valid UUID.');
      }
      noteId = noteIdRaw.trim().toLowerCase();
    }

    const rawName =
      'name' in file && typeof (file as File).name === 'string' && (file as File).name
        ? (file as File).name
        : 'attachment';
    const filename = sanitizeFilename(rawName);

    const arrayBuffer = await file.arrayBuffer();
    if (arrayBuffer.byteLength === 0) {
      throw new ValidationError('Uploaded file is empty.');
    }
    if (arrayBuffer.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new PayloadTooLargeError('File exceeds the 10 MB upload limit.');
    }

    const mimeType = detectAllowedMime(file.type, filename);
    if (!mimeType) {
      throw new ValidationError('Unsupported attachment type.');
    }

    const buffer = Buffer.from(arrayBuffer);
    const id = await withTransaction(async (client) => {
      if (noteId) {
        await assertNoteOwnedOrNull(client, userId, noteId);
      }
      const res = await client.query<{ id: string }>(
        `INSERT INTO attachments (user_id, note_id, filename, mime_type, size_bytes, data)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [userId, noteId, filename, mimeType, buffer.length, buffer]
      );
      return res.rows[0].id;
    });

    const url = `/api/attachments/${id}`;
    const inlineImage = isSafeInlineMime(mimeType);

    return NextResponse.json(
      {
        id,
        filename,
        mimeType,
        sizeBytes: buffer.length,
        url,
        markdown: inlineImage ? `![${filename}](${url})` : `[${filename}](${url})`,
      },
      { status: 201 }
    );
  } catch (err) {
    return apiError(err);
  }
}
