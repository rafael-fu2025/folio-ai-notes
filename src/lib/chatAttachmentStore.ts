import { ensureDatabaseReady, getPool } from '@/lib/db';
import { isUuid } from '@/lib/api';
import type { ChatAttachmentKind, ChatAttachmentMeta } from '@/lib/chatAttachments';

export interface ChatAttachmentStoredRow {
  id: string;
  user_id: string;
  filename: string;
  mime_type: string;
  size_bytes: number | string;
  kind: string;
  extracted_text: string;
  note: string;
  data?: Buffer | null;
  created_at: Date | string;
}

export interface LoadedChatAttachment {
  meta: ChatAttachmentMeta;
  extractedText: string;
  /** Raw bytes for images only (used for vision data URLs). */
  imageData: Buffer | null;
}

export function rowToChatAttachmentMeta(row: {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number | string;
  kind: string;
  extracted_text?: string | null;
  note?: string | null;
  created_at: Date | string;
}): ChatAttachmentMeta {
  const sizeBytes = typeof row.size_bytes === 'string' ? Number(row.size_bytes) : row.size_bytes;
  const text = row.extracted_text || '';
  const mime = (row.mime_type || '').toLowerCase();
  return {
    id: row.id,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : 0,
    kind: (row.kind || 'binary') as ChatAttachmentKind,
    hasText: text.trim().length > 0,
    textChars: text.length,
    image: row.kind === 'image' || mime.startsWith('image/'),
    note: row.note || '',
    url: `/api/chat/attachments/${row.id}`,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : new Date(row.created_at).toISOString(),
  };
}

export async function createChatAttachmentRecord(
  userId: string,
  input: {
    filename: string;
    mimeType: string;
    sizeBytes: number;
    kind: string;
    extractedText: string;
    note: string;
    data: Buffer;
  }
): Promise<ChatAttachmentMeta> {
  await ensureDatabaseReady();
  const res = await getPool().query<{
    id: string;
    filename: string;
    mime_type: string;
    size_bytes: string;
    kind: string;
    extracted_text: string;
    note: string;
    created_at: Date;
  }>(
    `INSERT INTO chat_attachments
       (user_id, filename, mime_type, size_bytes, kind, extracted_text, note, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, filename, mime_type, size_bytes::text AS size_bytes, kind, extracted_text, note, created_at`,
    [
      userId,
      input.filename,
      input.mimeType,
      input.sizeBytes,
      input.kind,
      input.extractedText,
      input.note,
      input.data,
    ]
  );
  return rowToChatAttachmentMeta(res.rows[0]);
}

/**
 * Load owned attachments by id, preserving the caller's order and ignoring
 * duplicate ids. Only image bytes are returned (non-image data stays in DB).
 */
export async function loadOwnedChatAttachments(
  userId: string,
  ids: string[]
): Promise<LoadedChatAttachment[]> {
  const unique: string[] = [];
  for (const raw of ids) {
    const id = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!id || !isUuid(id) || unique.includes(id)) continue;
    unique.push(id);
  }
  if (unique.length === 0) return [];
  await ensureDatabaseReady();
  const res = await getPool().query<ChatAttachmentStoredRow & { image_data: Buffer | null }>(
    `SELECT id, user_id, filename, mime_type, size_bytes, kind, extracted_text, note, created_at,
            CASE
              WHEN kind = 'image' OR mime_type ILIKE 'image/%' THEN data
              ELSE NULL
            END AS image_data
     FROM chat_attachments
     WHERE user_id = $1 AND id = ANY($2::uuid[])`,
    [userId, unique]
  );
  const byId = new Map(res.rows.map((row) => [row.id.toLowerCase(), row]));
  const out: LoadedChatAttachment[] = [];
  for (const id of unique) {
    const row = byId.get(id);
    if (!row) continue;
    const imageData = row.image_data
      ? Buffer.isBuffer(row.image_data)
        ? row.image_data
        : Buffer.from(row.image_data)
      : null;
    out.push({
      meta: rowToChatAttachmentMeta(row),
      extractedText: row.extracted_text || '',
      imageData,
    });
  }
  return out;
}

export async function deleteChatAttachmentRecord(userId: string, id: string): Promise<boolean> {
  await ensureDatabaseReady();
  const res = await getPool().query<{ id: string }>(
    `DELETE FROM chat_attachments WHERE id = $1 AND user_id = $2 RETURNING id`,
    [id.toLowerCase(), userId]
  );
  return res.rows.length > 0;
}

export async function getOwnedChatAttachment(
  userId: string,
  id: string
): Promise<{
  filename: string;
  mimeType: string;
  kind: string;
  sizeBytes: number;
  data: Buffer;
} | null> {
  await ensureDatabaseReady();
  const res = await getPool().query<{
    filename: string;
    mime_type: string;
    kind: string;
    size_bytes: string;
    data: Buffer;
  }>(
    `SELECT filename, mime_type, kind, size_bytes::text AS size_bytes, data
     FROM chat_attachments
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [id.toLowerCase(), userId]
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    filename: row.filename,
    mimeType: row.mime_type,
    kind: row.kind,
    sizeBytes: Number(row.size_bytes) || 0,
    data: Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data),
  };
}
