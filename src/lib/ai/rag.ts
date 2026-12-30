import crypto from 'node:crypto';
import { PoolClient } from 'pg';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { AiConfig } from '@/lib/types';
import { generateEmbedding, getEmbeddingModel } from './provider';

const CHUNK_SIZE = 900;
const CHUNK_OVERLAP = 150;
const MAX_INDEX_SOURCE_CHARS = 200_000;
/** Default minimum cosine similarity for semantic RAG hits. */
const DEFAULT_MIN_SIMILARITY = 0.2;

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

/**
 * Serialize an embedding as a pgvector literal without padding or truncation.
 * The stored dimension is the raw model dimension.
 */
export function formatVectorLiteral(vec: number[]): string {
  const sanitized = vec.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0));
  return `[${sanitized.join(',')}]`;
}

function hashChunk(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function isEmbeddingConfigured(aiConfig?: AiConfig | null): aiConfig is AiConfig {
  const endpoint = (aiConfig?.endpointUrl || '').trim();
  return Boolean(aiConfig && endpoint && endpoint !== 'configured-by-admin');
}

interface ExistingChunkRow {
  chunk_index: number;
  content_hash: string | null;
  embedding_text: string | null;
  embedding_model: string | null;
  embedding_dim: number | null;
}

/**
 * Re-index a note's chunks and embeddings.
 *
 * - Embeds only new/changed chunks; unchanged chunks (same sha256 content hash and
 *   embedding model) reuse the stored embedding from the previous row.
 * - Stores content_hash, embedding_model and the raw embedding dimension (no padding).
 * - Without an AI config, chunks are still stored with NULL embeddings so full-text
 *   search keeps working.
 *
 * @returns the number of chunks stored with a non-null embedding at the end of the sync
 *          (reused + newly generated).
 */
export async function syncNoteChunks(
  client: PoolClient,
  userId: string,
  noteId: string,
  title: string,
  content: string,
  aiConfig: AiConfig | null | undefined,
  options?: { transcriptText?: string; skipEmbeddings?: boolean }
): Promise<number> {
  let body = content || '';
  const transcript = (options?.transcriptText || '').trim();
  if (transcript) {
    body = `${body}\n\nTranscript:\n${transcript}`;
  }
  if (body.length > MAX_INDEX_SOURCE_CHARS) {
    body = body.slice(0, MAX_INDEX_SOURCE_CHARS);
  }

  const chunks = chunkNoteText(title, body);

  const existingRes = await client.query<ExistingChunkRow>(
    `SELECT chunk_index, content_hash,
            embedding::text AS embedding_text,
            embedding_model, embedding_dim
     FROM note_chunks
     WHERE note_id = $1 AND user_id = $2
     ORDER BY chunk_index ASC`,
    [noteId, userId]
  );

  const reuseByHash = new Map<
    string,
    { embeddingText: string; embeddingModel: string; embeddingDim: number }
  >();
  for (const row of existingRes.rows) {
    if (!row.content_hash || !row.embedding_text || !row.embedding_model) continue;
    if (reuseByHash.has(row.content_hash)) continue;
    const dim = row.embedding_dim ?? Number(row.embedding_text.split(',').length);
    if (!Number.isFinite(dim) || dim <= 0) continue;
    reuseByHash.set(row.content_hash, {
      embeddingText: row.embedding_text,
      embeddingModel: row.embedding_model,
      embeddingDim: dim,
    });
  }

  const canEmbed = !options?.skipEmbeddings && isEmbeddingConfigured(aiConfig);
  const currentModel = getEmbeddingModel(aiConfig);

  let embeddedCount = 0;
  let embeddingFailed = false;
  const rows: Array<{
    index: number;
    text: string;
    hash: string;
    vectorLiteral: string | null;
    embeddingModel: string | null;
    embeddingDim: number | null;
  }> = [];

  for (let idx = 0; idx < chunks.length; idx++) {
    const chunkText = chunks[idx];
    const hash = hashChunk(chunkText);
    let vectorLiteral: string | null = null;
    let embeddingModel: string | null = null;
    let embeddingDim: number | null = null;

    const reusable = reuseByHash.get(hash);
    if (reusable && (options?.skipEmbeddings || reusable.embeddingModel === currentModel)) {
      vectorLiteral = reusable.embeddingText;
      embeddingModel = reusable.embeddingModel;
      embeddingDim = reusable.embeddingDim;
    } else if (canEmbed && !embeddingFailed) {
      const embedding = await generateEmbedding(aiConfig, chunkText);
      if (embedding && embedding.length > 0) {
        vectorLiteral = formatVectorLiteral(embedding);
        embeddingModel = currentModel;
        embeddingDim = embedding.length;
      } else {
        // Stop hammering a failing/unsupported embeddings endpoint for remaining chunks.
        embeddingFailed = true;
      }
    }

    if (vectorLiteral) embeddedCount += 1;
    rows.push({
      index: idx,
      text: chunkText,
      hash,
      vectorLiteral,
      embeddingModel,
      embeddingDim,
    });
  }

  // Fast path: if chunk count, hashes, and embedding presence are unchanged,
  // skip DELETE + INSERT completely so rapid autosaves do zero unnecessary writes.
  if (
    existingRes.rows.length === rows.length &&
    rows.every((r, idx) => {
      const ex = existingRes.rows[idx];
      return (
        ex &&
        Number(ex.chunk_index) === r.index &&
        ex.content_hash === r.hash &&
        (ex.embedding_text ?? null) === r.vectorLiteral &&
        (ex.embedding_model ?? null) === r.embeddingModel
      );
    })
  ) {
    return embeddedCount;
  }

  await client.query(`DELETE FROM note_chunks WHERE note_id = $1 AND user_id = $2`, [
    noteId,
    userId,
  ]);

  // Batch inserts (up to 50 rows per query) so long 40-minute notes save in 1-2
  // round trips instead of 100 sequential queries.
  const BATCH_SIZE = 50;
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    const batch = rows.slice(start, start + BATCH_SIZE);
    const valuesSql: string[] = [];
    const params: unknown[] = [];
    let p = 1;
    for (const row of batch) {
      valuesSql.push(
        `($${p++}, $${p++}, $${p++}, $${p++}, $${p++}::vector, $${p++}, $${p++}, $${p++}, now())`
      );
      params.push(
        userId,
        noteId,
        row.index,
        row.text,
        row.vectorLiteral,
        row.hash,
        row.embeddingModel,
        row.embeddingDim
      );
    }
    await client.query(
      `INSERT INTO note_chunks
         (user_id, note_id, chunk_index, content, embedding, content_hash,
          embedding_model, embedding_dim, updated_at)
       VALUES ${valuesSql.join(', ')}`,
      params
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

interface RetrievedRow {
  note_id: string;
  title: string | null;
  note_type: string;
  folder: string | null;
  content: string;
  score: number;
}

function meetingsFilter(boolParam: string): string {
  return `(${boolParam}::boolean = false OR n.note_type = 'Meeting' OR EXISTS (
    SELECT 1 FROM transcript_segments ts WHERE ts.note_id = n.id AND ts.user_id = $1
  ))`;
}

function mapRetrievedRows(rows: RetrievedRow[]): RetrievedChunk[] {
  return rows.map((r) => ({
    noteId: r.note_id,
    title: r.title || 'Untitled',
    noteType: r.note_type,
    folder: r.folder || 'Unfiled',
    content: r.content,
    score: Number(r.score || 0),
  }));
}

function escapeLikePattern(query: string): string {
  return query.replace(/[\\%_]/g, '\\$&');
}

function getMinSimilarity(): number {
  const raw = Number(process.env.FOLIO_RAG_MIN_SIMILARITY);
  if (!Number.isFinite(raw)) return DEFAULT_MIN_SIMILARITY;
  return Math.min(1, Math.max(0, raw));
}

/** Restrict retrieval to one notebook, or to notes that belong to no notebook. */
export type NotebookFilter = { notebookId: string } | { unfiled: true };

/**
 * SQL fragment (and any trailing bind parameter) for a notebook filter. Both
 * retrieval queries already join `notes n`, so this needs no schema support.
 * `nextParam` is the 1-based position of the first bind parameter this adds.
 */
export function notebookFilterSql(
  filter: NotebookFilter | undefined,
  nextParam: number
): { sql: string; params: unknown[] } {
  if (!filter) return { sql: '', params: [] };
  if ('unfiled' in filter) return { sql: 'AND n.notebook_id IS NULL', params: [] };
  return { sql: `AND n.notebook_id = $${nextParam}`, params: [filter.notebookId] };
}

export async function retrieveRelevantChunks(
  userId: string,
  query: string,
  aiConfig: AiConfig,
  limit = 8,
  meetingsOnly = false,
  notebookFilter?: NotebookFilter
): Promise<RetrievedChunk[]> {
  await ensureDatabaseReady();
  const pool = getPool();
  const cleanQuery = (query || '').trim().slice(0, 1000);
  if (!cleanQuery) return [];

  // 1) Semantic search using the query embedding (model/dimension filtered).
  if (isEmbeddingConfigured(aiConfig)) {
    try {
      const queryVec = await generateEmbedding(aiConfig, cleanQuery);
      if (queryVec && queryVec.length > 0) {
        const vecLiteral = formatVectorLiteral(queryVec);
        const model = getEmbeddingModel(aiConfig);
        const dim = queryVec.length;
        const threshold = getMinSimilarity();
        // Existing parameters occupy $1..$8; the notebook filter (if any) binds $9.
        const scope = notebookFilterSql(notebookFilter, 9);

        const semanticRes = await pool.query<RetrievedRow>(
          `SELECT
             c.note_id,
             n.title,
             n.note_type,
             nb.name AS folder,
             c.content,
             (
               (1 - (c.embedding <=> $2::vector)) * 0.75
               + ts_rank_cd(to_tsvector('english', c.content), plainto_tsquery('english', $3)) * 0.25
             ) AS score
           FROM note_chunks c
           JOIN notes n ON n.id = c.note_id
           LEFT JOIN notebooks nb ON nb.id = n.notebook_id
           WHERE c.user_id = $1
             AND n.user_id = $1
             AND n.is_archived = false
             AND n.is_private = false
             AND c.embedding IS NOT NULL
             AND (c.embedding_model = $6 OR c.embedding_model IS NULL)
             AND vector_dims(c.embedding) = $7
             AND (1 - (c.embedding <=> $2::vector)) >= $8
             AND ${meetingsFilter('$5')}
             ${scope.sql}
           ORDER BY score DESC, n.updated_at DESC
           LIMIT $4`,
          [userId, vecLiteral, cleanQuery, limit, meetingsOnly, model, dim, threshold, ...scope.params]
        );

        if (semanticRes.rows.length > 0) {
          return mapRetrievedRows(semanticRes.rows);
        }
      }
    } catch (err) {
      // Dimension mismatch / missing pgvector function / endpoint error: fall back to FTS.
      console.error(
        '[rag] semantic retrieval failed, falling back to full-text search:',
        err instanceof Error ? err.message : err
      );
    }
  }

  // 2) PostgreSQL full-text search + escaped ILIKE fallback (no embedding model required).
  const escaped = escapeLikePattern(cleanQuery);
  // Existing parameters occupy $1..$5; the notebook filter (if any) binds $6.
  const scope = notebookFilterSql(notebookFilter, 6);
  const ftsRes = await pool.query<RetrievedRow>(
    `SELECT
       c.note_id,
       n.title,
       n.note_type,
       nb.name AS folder,
       c.content,
       (
         ts_rank_cd(to_tsvector('english', c.content), plainto_tsquery('english', $2))
         + CASE WHEN n.title ILIKE '%' || $5 || '%' ESCAPE '\\' THEN 0.5 ELSE 0 END
         + CASE WHEN c.content ILIKE '%' || $5 || '%' ESCAPE '\\' THEN 0.1 ELSE 0 END
       ) AS score
     FROM note_chunks c
     JOIN notes n ON n.id = c.note_id
     LEFT JOIN notebooks nb ON nb.id = n.notebook_id
     WHERE c.user_id = $1
       AND n.user_id = $1
       AND n.is_archived = false
       AND n.is_private = false
       AND ${meetingsFilter('$4')}
       ${scope.sql}
       AND (
         to_tsvector('english', c.content) @@ plainto_tsquery('english', $2)
         OR c.content ILIKE '%' || $5 || '%' ESCAPE '\\'
         OR n.title ILIKE '%' || $5 || '%' ESCAPE '\\'
       )
     ORDER BY score DESC, n.updated_at DESC
     LIMIT $3`,
    [userId, cleanQuery, limit, meetingsOnly, escaped, ...scope.params]
  );

  if (ftsRes.rows.length > 0) {
    return mapRetrievedRows(ftsRes.rows);
  }

  return [];
}
