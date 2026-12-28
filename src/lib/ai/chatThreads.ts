import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { NotFoundError, ValidationError } from '@/lib/api';
import type { AiChatMessage, AiThreadKind, AiThreadMeta } from '@/lib/types';

/**
 * AI chat threads: one conversation per scope (the whole workspace, Unfiled, or
 * a notebook). Every function is scoped to the owning user via bind parameters.
 */

type Queryable = Pick<Pool | PoolClient, 'query'>;

export interface ChatThreadRow extends QueryResultRow {
  id: string;
  user_id: string;
  kind: AiThreadKind;
  notebook_id: string | null;
  title: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ChatMessageRow extends QueryResultRow {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: AiChatMessage['citations'] | null;
  insertable: string | null;
  is_error: boolean;
  tool_calls: AiChatMessage['toolCalls'] | null;
  thinking: string | null;
  attachments: AiChatMessage['attachments'] | null;
}

const THREAD_COLUMNS = 'id, user_id, kind, notebook_id, title, created_at, updated_at';

const toEpoch = (value: Date | string): number => new Date(value).getTime();

/** A notebook thread whose notebook no longer exists. Kept as a previous chat. */
export function isArchivedThread(thread: Pick<ChatThreadRow, 'kind' | 'notebook_id'>): boolean {
  return thread.kind === 'notebook' && thread.notebook_id === null;
}

export function toThreadMeta(
  row: ChatThreadRow & { message_count?: number | string }
): AiThreadMeta {
  return {
    id: row.id,
    kind: row.kind,
    notebookId: row.notebook_id,
    title: row.title,
    createdAt: toEpoch(row.created_at),
    updatedAt: toEpoch(row.updated_at),
    messageCount: Number(row.message_count ?? 0),
  };
}

export function mapChatMessageRow(r: ChatMessageRow): AiChatMessage {
  return {
    role: r.role,
    text: r.content,
    citations: Array.isArray(r.citations) ? r.citations : [],
    insertable: r.insertable ?? null,
    error: Boolean(r.is_error),
    toolCalls:
      Array.isArray(r.tool_calls) && r.tool_calls.length ? (r.tool_calls as AiChatMessage['toolCalls']) : undefined,
    thinking: r.thinking || undefined,
    attachments: Array.isArray(r.attachments) && r.attachments.length > 0 ? r.attachments : undefined,
  };
}

/** Load a thread only if it belongs to the user (404 for missing and foreign alike). */
export async function getOwnedThread(db: Queryable, userId: string, threadId: string): Promise<ChatThreadRow> {
  const res = await db.query<ChatThreadRow>(
    `SELECT ${THREAD_COLUMNS} FROM ai_chat_threads WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [threadId, userId]
  );
  const row = res.rows[0];
  if (!row) throw new NotFoundError('Chat thread not found.');
  return row;
}

/**
 * Return the user's thread for a scope, creating it on first use. The fixed
 * kinds (workspace, unfiled) are unique per user and notebook threads are
 * unique per notebook, so this is idempotent under concurrent requests.
 */
export async function getOrCreateThread(
  db: Queryable,
  userId: string,
  input: { kind: AiThreadKind; notebookId?: string | null }
): Promise<ChatThreadRow> {
  let notebookId: string | null = null;
  let title = input.kind === 'workspace' ? 'All notebooks' : input.kind === 'unfiled' ? 'Unfiled' : '';

  if (input.kind === 'notebook') {
    if (!input.notebookId) throw new ValidationError('notebookId is required for a notebook thread.');
    const nb = await db.query<{ id: string; name: string }>(
      `SELECT id, name FROM notebooks WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [input.notebookId, userId]
    );
    const notebook = nb.rows[0];
    if (!notebook) throw new NotFoundError('Notebook not found.');
    notebookId = notebook.id;
    title = notebook.name;
  }

  const existing = await db.query<ChatThreadRow>(
    input.kind === 'notebook'
      ? `SELECT ${THREAD_COLUMNS} FROM ai_chat_threads
         WHERE user_id = $1 AND kind = 'notebook' AND notebook_id = $2 LIMIT 1`
      : `SELECT ${THREAD_COLUMNS} FROM ai_chat_threads WHERE user_id = $1 AND kind = $2 LIMIT 1`,
    input.kind === 'notebook' ? [userId, notebookId] : [userId, input.kind]
  );
  const found = existing.rows[0];
  if (found) {
    // Keep the stored name in step with notebook renames (not an activity bump).
    if (input.kind === 'notebook' && found.title !== title) {
      const renamed = await db.query<ChatThreadRow>(
        `UPDATE ai_chat_threads SET title = $3 WHERE id = $1 AND user_id = $2 RETURNING ${THREAD_COLUMNS}`,
        [found.id, userId, title]
      );
      return renamed.rows[0] ?? found;
    }
    return found;
  }

  const inserted = await db.query<ChatThreadRow>(
    `INSERT INTO ai_chat_threads (user_id, kind, notebook_id, title)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING
     RETURNING ${THREAD_COLUMNS}`,
    [userId, input.kind, notebookId, title]
  );
  if (inserted.rows[0]) return inserted.rows[0];

  // A concurrent request won the race; return its row.
  const winner = await db.query<ChatThreadRow>(
    input.kind === 'notebook'
      ? `SELECT ${THREAD_COLUMNS} FROM ai_chat_threads
         WHERE user_id = $1 AND kind = 'notebook' AND notebook_id = $2 LIMIT 1`
      : `SELECT ${THREAD_COLUMNS} FROM ai_chat_threads WHERE user_id = $1 AND kind = $2 LIMIT 1`,
    input.kind === 'notebook' ? [userId, notebookId] : [userId, input.kind]
  );
  const row = winner.rows[0];
  if (!row) throw new Error('Could not resolve chat thread.');
  return row;
}

/** All of the user's threads, most recently active first. */
export async function listThreads(db: Queryable, userId: string): Promise<AiThreadMeta[]> {
  const res = await db.query<ChatThreadRow & QueryResultRow & { message_count: number }>(
    `SELECT t.id, t.user_id, t.kind, t.notebook_id, t.title, t.created_at, t.updated_at,
            (SELECT count(*) FROM ai_chat_messages m WHERE m.thread_id = t.id)::int AS message_count
     FROM ai_chat_threads t
     WHERE t.user_id = $1
     ORDER BY t.updated_at DESC, t.created_at DESC`,
    [userId]
  );
  return res.rows.map((row) => toThreadMeta(row));
}

/** A thread's messages and compaction state. */
export async function loadThread(
  db: Queryable,
  userId: string,
  threadId: string
): Promise<{ thread: AiThreadMeta; messages: AiChatMessage[]; summary: string; compactedCount: number }> {
  const thread = await getOwnedThread(db, userId, threadId);
  const [msgRes, sessRes] = await Promise.all([
    db.query<ChatMessageRow>(
      `SELECT id, role, content, citations, insertable, is_error, tool_calls, thinking, attachments
       FROM ai_chat_messages
       WHERE thread_id = $1 AND user_id = $2
       ORDER BY created_at ASC`,
      [threadId, userId]
    ),
    db.query<{ summary: string; compacted_count: number }>(
      `SELECT summary, compacted_count FROM ai_chat_sessions WHERE thread_id = $1 AND user_id = $2`,
      [threadId, userId]
    ),
  ]);
  return {
    thread: toThreadMeta({ ...thread, message_count: msgRes.rows.length }),
    messages: msgRes.rows.map(mapChatMessageRow),
    summary: sessRes.rows[0]?.summary || '',
    compactedCount: Number(sessRes.rows[0]?.compacted_count || 0),
  };
}

/** Remove a thread's messages and compaction state; the thread itself remains. */
export async function clearThread(db: Queryable, userId: string, threadId: string): Promise<void> {
  await db.query(`DELETE FROM ai_chat_messages WHERE thread_id = $1 AND user_id = $2`, [threadId, userId]);
  await db.query(`DELETE FROM ai_chat_sessions WHERE thread_id = $1 AND user_id = $2`, [threadId, userId]);
}

/** Delete the thread; its messages and compaction state cascade. */
export async function deleteThread(db: Queryable, userId: string, threadId: string): Promise<void> {
  await getOwnedThread(db, userId, threadId);
  await db.query(`DELETE FROM ai_chat_threads WHERE id = $1 AND user_id = $2`, [threadId, userId]);
}

/** Mark the thread as recently active (cheap; used for ordering in the picker). */
export async function touchThread(db: Queryable, threadId: string): Promise<void> {
  await db.query(`UPDATE ai_chat_threads SET updated_at = now() WHERE id = $1`, [threadId]);
}
