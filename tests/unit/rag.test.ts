import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AiConfig } from '@/lib/types';

const generateEmbeddingMock = vi.fn();

vi.mock('@/lib/ai/provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ai/provider')>();
  return {
    ...actual,
    generateEmbedding: (...args: unknown[]) => generateEmbeddingMock(...args),
  };
});

// retrieveRelevantChunks reaches the database through the pool; capture its queries.
const poolQueryMock = vi.fn();
vi.mock('@/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db')>();
  return {
    ...actual,
    ensureDatabaseReady: vi.fn(async () => undefined),
    getPool: () => ({ query: poolQueryMock }),
  };
});

import {
  chunkNoteText,
  formatVectorLiteral,
  notebookFilterSql,
  retrieveRelevantChunks,
  syncNoteChunks,
} from '@/lib/ai/rag';

interface RecordedQuery {
  sql: string;
  params: unknown[];
}

function makeFakeClient(existingRows: Array<Record<string, unknown>>): {
  client: PoolClient;
  queries: RecordedQuery[];
  inserts: unknown[][];
} {
  const queries: RecordedQuery[] = [];
  const inserts: unknown[][] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (/^\s*SELECT/i.test(sql)) {
        return { rows: existingRows, rowCount: existingRows.length };
      }
      if (/INSERT INTO note_chunks/i.test(sql)) {
        // Unpack batched multi-row inserts (8 bind parameters per row)
        for (let i = 0; i < params.length; i += 8) {
          inserts.push(params.slice(i, i + 8));
        }
        return { rows: [], rowCount: Math.floor(params.length / 8) };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as PoolClient;
  return { client, queries, inserts };
}

const LOCAL_CONFIG: AiConfig = {
  provider: 'local',
  endpointUrl: 'http://localhost:11434/v1/chat/completions',
  model: 'llama3.2',
  apiKey: '',
  temperature: 0.3,
  tone: 'concise',
  systemPrompt: '',
};

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

afterEach(() => {
  generateEmbeddingMock.mockReset();
});

describe('syncNoteChunks', () => {
  it('stores chunks with hashes and NULL embeddings when no AI config is available', async () => {
    const { client, inserts } = makeFakeClient([]);
    const count = await syncNoteChunks(client, 'user-1', 'note-1', 'Title', 'Body', null);
    expect(count).toBe(0);
    expect(generateEmbeddingMock).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(1);
    const [userId, noteId, index, content, vector, hash, model, dim] = inserts[0];
    expect(userId).toBe('user-1');
    expect(noteId).toBe('note-1');
    expect(index).toBe(0);
    expect(content).toBe('# Title\n\nBody');
    expect(vector).toBeNull();
    expect(hash).toBe(sha256('# Title\n\nBody'));
    expect(model).toBeNull();
    expect(dim).toBeNull();
  });

  it('reuses embeddings by content_hash + model and only embeds changed chunks', async () => {
    const oldChunk = '# Title\n\nOld body';
    const longTitle = 'Title';
    const body = 'A'.repeat(1200) + '\n\n' + 'B'.repeat(600);
    const newChunks = chunkNoteText(longTitle, body);
    expect(newChunks.length).toBeGreaterThan(1);

    // First new chunk already exists with a stored embedding; all others are new.
    const existing = [
      {
        chunk_index: 0,
        content_hash: sha256(newChunks[0]),
        embedding_text: '[1,2,3,4]',
        embedding_model: 'nomic-embed-text',
        embedding_dim: 4,
      },
    ];
    const { client, inserts } = makeFakeClient(existing);
    generateEmbeddingMock.mockResolvedValue([9, 8, 7, 6, 5]);

    const count = await syncNoteChunks(client, 'u1', 'n1', longTitle, body, LOCAL_CONFIG);

    expect(count).toBe(newChunks.length);
    expect(generateEmbeddingMock).toHaveBeenCalledTimes(newChunks.length - 1);
    for (let i = 1; i < newChunks.length; i++) {
      expect(generateEmbeddingMock).toHaveBeenNthCalledWith(i, LOCAL_CONFIG, newChunks[i]);
    }

    const first = inserts[0];
    expect(first[4]).toBe('[1,2,3,4]');
    expect(first[5]).toBe(sha256(newChunks[0]));
    expect(first[6]).toBe('nomic-embed-text');
    expect(first[7]).toBe(4);

    // Raw 5-dim vector is stored as-is (no 1536 padding/truncation).
    const second = inserts[1];
    expect(second[4]).toBe(formatVectorLiteral([9, 8, 7, 6, 5]));
    expect(second[7]).toBe(5);

    // Ensure old chunk was not re-embedded even though it is unrelated.
    expect(newChunks[0]).not.toBe(oldChunk);
  });

  it('regenerates embeddings when the configured embedding model changes', async () => {
    const chunk = '# Title\n\nBody';
    const existing = [
      {
        chunk_index: 0,
        content_hash: sha256(chunk),
        embedding_text: '[1,2,3]',
        embedding_model: 'text-embedding-3-small',
        embedding_dim: 3,
      },
    ];
    const { client, inserts } = makeFakeClient(existing);
    generateEmbeddingMock.mockResolvedValue([4, 5, 6, 7]);

    const count = await syncNoteChunks(client, 'u1', 'n1', 'Title', 'Body', LOCAL_CONFIG);
    expect(count).toBe(1);
    expect(generateEmbeddingMock).toHaveBeenCalledTimes(1);
    expect(inserts[0][4]).toBe('[4,5,6,7]');
    expect(inserts[0][6]).toBe('nomic-embed-text');
    expect(inserts[0][7]).toBe(4);
  });

  it('appends transcript text and truncates oversized sources', async () => {
    const { client, inserts, queries } = makeFakeClient([]);
    await syncNoteChunks(client, 'u1', 'n1', 'Meeting', 'Notes', null, {
      transcriptText: 'Speaker: hello',
    });
    expect(inserts[0][3]).toBe('# Meeting\n\nNotes\n\nTranscript:\nSpeaker: hello');
    expect(queries[0].sql).toContain('embedding::text');

    const { client: bigClient, inserts: bigInserts } = makeFakeClient([]);
    await syncNoteChunks(bigClient, 'u1', 'n2', 'Big', 'x'.repeat(250_000), null);
    const totalLen = (bigInserts as unknown[][]).reduce(
      (sum, row) => sum + String(row[3]).length,
      0
    );
    expect(totalLen).toBeLessThan(260_000);
  });

  it('keeps chunks without embeddings when embedding generation fails and stops hammering the endpoint', async () => {
    const body = 'A'.repeat(1200) + '\n\n' + 'B'.repeat(1200) + '\n\n' + 'C'.repeat(1200);
    const { client, inserts } = makeFakeClient([]);
    generateEmbeddingMock.mockResolvedValue(null);
    const count = await syncNoteChunks(client, 'u1', 'n1', 'Title', body, LOCAL_CONFIG);
    expect(count).toBe(0);
    // Stops immediately after the first failed chunk instead of looping over all chunks
    expect(generateEmbeddingMock).toHaveBeenCalledTimes(1);
    expect(inserts.length).toBeGreaterThan(2);
    expect(inserts[0][4]).toBeNull();
    expect(inserts[0][6]).toBeNull();
    expect(inserts[0][7]).toBeNull();
  });

  it('skips network embedding calls during interactive saves while preserving cached embeddings', async () => {
    const body = 'A'.repeat(1200) + '\n\n' + 'B'.repeat(600);
    const chunks = chunkNoteText('Title', body);
    const existing = [
      {
        chunk_index: 0,
        content_hash: sha256(chunks[0]),
        embedding_text: '[1,2,3]',
        embedding_model: 'nomic-embed-text',
        embedding_dim: 3,
      },
    ];
    const { client, inserts } = makeFakeClient(existing);
    const count = await syncNoteChunks(client, 'u1', 'n1', 'Title', body, LOCAL_CONFIG, {
      skipEmbeddings: true,
    });
    expect(count).toBe(1);
    expect(generateEmbeddingMock).not.toHaveBeenCalled();
    expect(inserts[0][4]).toBe('[1,2,3]');
    expect(inserts[1][4]).toBeNull();
  });

  it('skips DELETE and INSERT when chunk hashes and embeddings are unchanged', async () => {
    const chunk = '# Title\n\nUnchanged body';
    const existing = [
      {
        chunk_index: 0,
        content_hash: sha256(chunk),
        embedding_text: '[1,2]',
        embedding_model: 'nomic-embed-text',
        embedding_dim: 2,
      },
    ];
    const { client, queries, inserts } = makeFakeClient(existing);
    const count = await syncNoteChunks(client, 'u1', 'n1', 'Title', 'Unchanged body', LOCAL_CONFIG, {
      skipEmbeddings: true,
    });
    expect(count).toBe(1);
    expect(inserts).toHaveLength(0);
    expect(queries.some((q) => /DELETE FROM note_chunks/i.test(q.sql))).toBe(false);
  });
});

describe('notebook-scoped retrieval', () => {
  const HIT = { note_id: 'n1', title: 'T', note_type: 'Note', folder: 'Alpha', content: 'c', score: 0.9 };
  // LOCAL_CONFIG already has an endpoint, so embeddings are "configured".
  const WITHOUT_EMBEDDINGS: AiConfig = { ...LOCAL_CONFIG, endpointUrl: '' };

  beforeEach(() => {
    poolQueryMock.mockReset();
    poolQueryMock.mockResolvedValue({ rows: [HIT], rowCount: 1 });
    generateEmbeddingMock.mockReset();
    generateEmbeddingMock.mockResolvedValue([0.1, 0.2, 0.3]);
  });

  it('renders a notebook filter as SQL plus a trailing bind parameter', () => {
    expect(notebookFilterSql(undefined, 9)).toEqual({ sql: '', params: [] });
    expect(notebookFilterSql({ unfiled: true }, 9)).toEqual({ sql: 'AND n.notebook_id IS NULL', params: [] });
    expect(notebookFilterSql({ notebookId: 'nb-1' }, 9)).toEqual({ sql: 'AND n.notebook_id = $9', params: ['nb-1'] });
    expect(notebookFilterSql({ notebookId: 'nb-1' }, 6)).toEqual({ sql: 'AND n.notebook_id = $6', params: ['nb-1'] });
  });

  it('binds the notebook after the semantic query’s existing parameters ($9)', async () => {
    const out = await retrieveRelevantChunks('u1', 'query', LOCAL_CONFIG, 8, false, { notebookId: 'nb-1' });
    expect(out.map((c) => c.noteId)).toEqual(['n1']);
    const [sql, params] = poolQueryMock.mock.calls[0];
    expect(sql).toContain('AND n.notebook_id = $9');
    expect(params).toHaveLength(9);
    expect(params[8]).toBe('nb-1'); // appended after the 8 existing parameters
  });

  it('limits Unfiled chats to notes without a notebook, adding no parameter', async () => {
    await retrieveRelevantChunks('u1', 'query', LOCAL_CONFIG, 8, false, { unfiled: true });
    const [sql, params] = poolQueryMock.mock.calls[0];
    expect(sql).toContain('AND n.notebook_id IS NULL');
    expect(params).toHaveLength(8);
  });

  it('leaves the query untouched when no notebook filter is given', async () => {
    await retrieveRelevantChunks('u1', 'query', LOCAL_CONFIG, 8, false);
    const [sql, params] = poolQueryMock.mock.calls[0];
    expect(sql).not.toContain('AND n.notebook_id'); // the join stays; no filter clause is added
    expect(params).toHaveLength(8);
  });

  it('applies the same filter on the full-text fallback ($6 there)', async () => {
    await retrieveRelevantChunks('u1', 'query', WITHOUT_EMBEDDINGS, 8, false, { notebookId: 'nb-1' });
    expect(generateEmbeddingMock).not.toHaveBeenCalled();
    const [sql, params] = poolQueryMock.mock.calls[0];
    expect(sql).toContain("plainto_tsquery('english', $2)");
    expect(sql).toContain('AND n.notebook_id = $6');
    expect(params).toHaveLength(6);
    expect(params[5]).toBe('nb-1');
  });
});
