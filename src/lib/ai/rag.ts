import { PoolClient } from 'pg';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { AiConfig } from '@/lib/types';
import { generateEmbedding } from './provider';

const TARGET_DIM = 1536;
const CHUNK_SIZE = 900;
const CHUNK_OVERLAP = 150;

export function chunkNoteText(title: string, content: string): string[] {
  const normalized = `${title ? `# ${title}\n\n` : ''}${content || ''}`.trim();
  if (!normalized) return [];
  if (normalized.length <= CHUNK_SIZE) return [normalized];

  const chunks: string[] = [];
  let start = 0;
  while (start < normalized.length) {
    let end = Math.min(normalized.length, start + CHUNK_SIZE);
    if (end < normalized.length) {
      const lastBreak = Math.max(
        normalized.lastIndexOf('\n\n', end),
        normalized.lastIndexOf('\n', end),
        normalized.lastIndexOf('. ', end)
      );
      if (lastBreak > start + CHUNK_SIZE * 0.5) {
        end = lastBreak + 1;
      }
    }
    const piece = normalized.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= normalized.length) break;
    start = Math.max(end - CHUNK_OVERLAP, start + 1);
  }
  return chunks;
}

export function normalizeVector1536(vec: number[]): string {
  const out = new Array<number>(TARGET_DIM).fill(0);
  const limit = Math.min(vec.length, TARGET_DIM);
  for (let i = 0; i < limit; i++) {
    const val = vec[i];
    out[i] = Number.isFinite(val) ? val : 0;
  }
  return `[${out.join(',')}]`;
}

export async function syncNoteChunks(
  client: PoolClient,
  userId: string,
  noteId: string,
  title: string,
  content: string,
  aiConfig?: AiConfig | null
): Promise<number> {
  await client.query(`DELETE FROM note_chunks WHERE note_id = $1 AND user_id = $2`, [
    noteId,
    userId,
  ]);

  const chunks = chunkNoteText(title, content);
  if (chunks.length === 0) return 0;

  let embeddedCount = 0;
  for (let idx = 0; idx < chunks.length; idx++) {
    const chunkText = chunks[idx];
    let vecLiteral: string | null = null;
    if (aiConfig?.endpointUrl) {
      const emb = await generateEmbedding(aiConfig, chunkText);
      if (emb) {
        vecLiteral = normalizeVector1536(emb);
        embeddedCount += 1;
      }
    }
    await client.query(
      `INSERT INTO note_chunks (user_id, note_id, chunk_index, content, embedding, updated_at)
       VALUES ($1, $2, $3, $4, $5::vector, now())`,
      [userId, noteId, idx, chunkText, vecLiteral]
    );
  }
  return embeddedCount;
}

export interface RetrievedChunk {
  noteId: string;
  title: string;
  noteType: string;
  folder: string;
  content: string;
  score: number;
}

export async function retrieveRelevantChunks(
  userId: string,
  query: string,
  aiConfig: AiConfig,
  limit = 8,
  meetingsOnly = false
): Promise<RetrievedChunk[]> {
  await ensureDatabaseReady();
  const pool = getPool();

  const queryVec = await generateEmbedding(aiConfig, query);

  if (queryVec) {
    const vecLiteral = normalizeVector1536(queryVec);
    const res = await pool.query<{
      note_id: string;
      title: string;
      note_type: string;
      folder: string | null;
      content: string;
      score: number;
    }>(
      `SELECT
         c.note_id,
         n.title,
         n.note_type,
         nb.name AS folder,
         c.content,
         (
           CASE WHEN c.embedding IS NOT NULL
             THEN (1 - (c.embedding <=> $2::vector)) * 0.75
             ELSE 0
           END
           + ts_rank_cd(to_tsvector('english', c.content), plainto_tsquery('english', $3)) * 0.25
         ) AS score
       FROM note_chunks c
       JOIN notes n ON n.id = c.note_id
       LEFT JOIN notebooks nb ON nb.id = n.notebook_id
       WHERE c.user_id = $1 AND n.is_archived = false AND n.is_private = false
         AND ($5::boolean = false OR n.note_type = 'Meeting' OR EXISTS (SELECT 1 FROM transcript_segments ts WHERE ts.note_id = n.id))
       ORDER BY score DESC, n.updated_at DESC
       LIMIT $4`,
      [userId, vecLiteral, query, limit, meetingsOnly]
    );

    if (res.rows.length > 0) {
      return res.rows.map((r) => ({
        noteId: r.note_id,
        title: r.title || 'Untitled',
        noteType: r.note_type,
        folder: r.folder || 'Unfiled',
        content: r.content,
        score: Number(r.score || 0),
      }));
    }
  }

  // Hybrid PostgreSQL Full-Text Search + ILIKE fallback (always works even without an embedding model)
  const ftsRes = await pool.query<{
    note_id: string;
    title: string;
    note_type: string;
    folder: string | null;
    content: string;
    score: number;
  }>(
    `SELECT
       c.note_id,
       n.title,
       n.note_type,
       nb.name AS folder,
       c.content,
       (
         ts_rank_cd(to_tsvector('english', c.content), plainto_tsquery('english', $2))
         + CASE WHEN n.title ILIKE '%' || $2 || '%' THEN 0.5 ELSE 0 END
       ) AS score
     FROM note_chunks c
     JOIN notes n ON n.id = c.note_id
     LEFT JOIN notebooks nb ON nb.id = n.notebook_id
     WHERE c.user_id = $1
       AND n.is_archived = false
       AND n.is_private = false
       AND ($4::boolean = false OR n.note_type = 'Meeting' OR EXISTS (SELECT 1 FROM transcript_segments ts WHERE ts.note_id = n.id))
       AND (
         to_tsvector('english', c.content) @@ plainto_tsquery('english', $2)
         OR c.content ILIKE '%' || $2 || '%'
         OR n.title ILIKE '%' || $2 || '%'
       )
     ORDER BY score DESC, n.updated_at DESC
     LIMIT $3`,
    [userId, query, limit, meetingsOnly]
  );

  if (ftsRes.rows.length > 0) {
    return ftsRes.rows.map((r) => ({
      noteId: r.note_id,
      title: r.title || 'Untitled',
      noteType: r.note_type,
      folder: r.folder || 'Unfiled',
      content: r.content,
      score: Number(r.score || 0),
    }));
  }

  return [];
}
