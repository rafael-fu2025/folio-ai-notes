import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

const MAX_BYTES = 10 * 1024 * 1024; // 10MB

export async function POST(req: Request) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const formData = await req.formData();
    const file = formData.get('file');
    const noteId = formData.get('noteId');

    if (!(file instanceof Blob)) {
      return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    if (arrayBuffer.byteLength === 0) {
      return NextResponse.json({ error: 'Uploaded file is empty.' }, { status: 400 });
    }
    if (arrayBuffer.byteLength > MAX_BYTES) {
      return NextResponse.json(
        { error: 'File exceeds the 10 MB upload limit.' },
        { status: 413 }
      );
    }

    const filename =
      'name' in file && typeof (file as File).name === 'string' && (file as File).name
        ? (file as File).name
        : 'attachment';
    const mimeType = file.type || 'application/octet-stream';
    const buffer = Buffer.from(arrayBuffer);

    const res = await getPool().query<{ id: string }>(
      `INSERT INTO attachments (user_id, note_id, filename, mime_type, size_bytes, data)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        userId,
        typeof noteId === 'string' && noteId.trim() ? noteId.trim() : null,
        filename,
        mimeType,
        buffer.length,
        buffer,
      ]
    );

    const id = res.rows[0].id;
    const isImage = mimeType.startsWith('image/');
    const url = `/api/attachments/${id}`;

    return NextResponse.json(
      {
        id,
        filename,
        mimeType,
        sizeBytes: buffer.length,
        url,
        markdown: isImage ? `![${filename}](${url})` : `[${filename}](${url})`,
      },
      { status: 201 }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to upload attachment';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
