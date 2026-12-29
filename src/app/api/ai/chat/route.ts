import { NextResponse } from 'next/server';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { AiCitation } from '@/lib/types';
import {
  ChatTurn,
  compactChatHistory,
  openOpenAICompatibleStream,
  requestOpenAICompatible,
} from '@/lib/ai/provider';
import { retrieveRelevantChunks, type NotebookFilter } from '@/lib/ai/rag';
import { clearThread, getOrCreateThread, getOwnedThread, touchThread } from '@/lib/ai/chatThreads';
import {
  AgentRunError,
  buildAgentMessages,
  formatHistoryTurnWithTools,
  runAgentChat,
  runAgentChatEvents,
  type AgentRunResult,
} from '@/lib/ai/agentRunner';
import { getActiveToolDefinitions } from '@/lib/ai/agentTools';
import { getSerperEndpointOverride, getWebSearchConfig } from '@/lib/webSearchConfig';
import {
  createPendingApproval,
  extractUrlsFromText,
  fetchUrlRequiresApproval,
  linkApprovalsToMessage,
  normalizeTrustedUrl,
  toolRequiresApproval,
} from '@/lib/ai/agentApprovals';
import { prepareAgentApproval } from '@/lib/ai/approvalPreview';
import type {
  AgentSseEvent,
  AgentToolCallInfo,
  AgentToolContext,
  AgentWebSource,
} from '@/lib/ai/agentTypes';
import { requireUser } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import {
  apiError,
  assertSameOrigin,
  parseUuidParam,
  readJson,
  ValidationError,
} from '@/lib/api';
import { aiChatSchema } from '@/lib/validation';
import { loadOwnedNoteForAi } from '@/lib/ownership';
import { buildNoteContent, noteTitle } from '@/lib/ai/noteContext';
import { enforceRateLimitAsync, enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { loadOwnedChatAttachments } from '@/lib/chatAttachmentStore';
import { applyRequestedModel } from '@/lib/modelOptions';
import {
  buildChatAttachmentContext,
} from '@/lib/ai/chatAttachmentContext';
import type { ChatAttachmentMeta } from '@/lib/chatAttachments';
import { requireServiceUser } from '@/lib/serviceGuards';
import { isServiceDisabled } from '@/lib/services';
import { runWithAiTelemetryContext } from '@/lib/ai/telemetry';

export const dynamic = 'force-dynamic';

const COMPACT_THRESHOLD = 120;
const KEEP_RECENT_TURNS = 60;
const MAX_CHAT_REQUEST_BYTES = 4_000_000;
const CHAT_RATE_LIMIT = { max: 120, windowMs: 60_000 };
const TRUNCATED_AGENT_ERROR =
  'The assistant reached the tool-call limit before producing an answer. Please try again or ask a narrower question.';

function buildSnippet(content: string): string {
  // Citation excerpt only — an untitled or non-empty note must never be
  // labelled "Empty note" from a display helper.
  const clean = content
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/[`*>[\]]/g, '')
    .trim();
  return clean.slice(0, 160);
}

interface ContextSource {
  /** Note id; empty for web sources. */
  noteId: string;
  title: string;
  snippet: string;
  /** Set for web sources: the page URL the citation links to. */
  url?: string;
}

function extractCitations(text: string, sources: ContextSource[]): AiCitation[] {
  const citedNums = new Set<number>();
  const matches = text.match(/\[(\d+)\]/g) || [];
  for (const m of matches) {
    const n = Number(m.slice(1, -1));
    if (n >= 1 && n <= sources.length) citedNums.add(n);
  }
  return Array.from(citedNums)
    .sort((a, b) => a - b)
    .map((num) => ({
      num,
      noteId: sources[num - 1].noteId,
      title: sources[num - 1].title,
      snippet: sources[num - 1].snippet,
      ...(sources[num - 1].url ? { url: sources[num - 1].url } : {}),
    }));
}

/** Normalize tool calls for SSE/JSON output: settled status values only. */
function publicToolCalls(calls: AgentToolCallInfo[]): AgentToolCallInfo[] {
  return calls.map((call) => {
    const isError = Boolean(call.error) || call.status === 'error';
    const pending = call.status === 'pending_approval';
    return {
      id: call.id,
      name: call.name,
      arguments: call.arguments || {},
      output: call.output,
      durationMs: call.durationMs,
      error: isError,
      status: pending ? 'pending_approval' : isError ? 'error' : 'complete',
      ...(pending || call.approvalId
        ? {
            approvalId: call.approvalId,
            approvalExpiresAt: call.approvalExpiresAt,
            approvalStatus: call.approvalStatus,
            ...(call.approvalPreview ? { approvalPreview: call.approvalPreview } : {}),
          }
        : {}),
    };
  });
}

function sseFrame(event: AgentSseEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

async function persistChatExchange(
  userId: string,
  threadId: string,
  userQuestion: string,
  assistantText: string,
  citations: AiCitation[],
  insertable: string | null,
  clientId?: string,
  toolCalls?: AgentToolCallInfo[],
  thinking?: string,
  attachments?: ChatAttachmentMeta[]
): Promise<string | null> {
  try {
    await ensureDatabaseReady();
    const pool = getPool();
    await pool.query(
      `INSERT INTO ai_chat_messages (user_id, thread_id, role, content, citations, insertable, is_error, attachments)
       VALUES ($1, $2, 'user', $3, '[]'::jsonb, NULL, false, $4::jsonb)`,
      [userId, threadId, userQuestion, JSON.stringify(attachments ?? [])]
    );
    const hasToolCalls = Boolean(toolCalls && toolCalls.length > 0);
    let assistantMessageId: string | null = null;
    if (assistantText.trim() || hasToolCalls) {
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO ai_chat_messages (user_id, thread_id, role, content, citations, insertable, is_error, tool_calls, thinking)
         VALUES ($1, $2, 'assistant', $3, $4::jsonb, $5, false, $6::jsonb, $7)
         RETURNING id`,
        [
          userId,
          threadId,
          assistantText,
          JSON.stringify(citations),
          insertable,
          JSON.stringify(toolCalls ?? []),
          thinking ?? '',
        ]
      );
      assistantMessageId = inserted.rows[0]?.id ?? null;
    }
    await touchThread(pool, threadId);
    publishWorkspaceEvent(userId, { resource: 'workspace', clientId });
    return assistantMessageId;
  } catch (err) {
    // Non-fatal if DB persistence fails during streaming
    console.error('[ai/chat] failed to persist chat exchange:', err instanceof Error ? err.message : err);
    return null;
  }
}

function sseHeaders(): Record<string, string> {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  };
}

export async function DELETE(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireUser();
    await enforceRateLimitAsync(req, 'ai-chat-delete', CHAT_RATE_LIMIT);
    await ensureDatabaseReady();
    const clientId = req.headers.get('x-folio-client-id') || undefined;
    const pool = getPool();
    // With ?threadId= only that conversation is cleared; without it, everything.
    const threadParam = new URL(req.url).searchParams.get('threadId');
    if (threadParam) {
      const threadId = parseUuidParam(threadParam, 'threadId');
      await getOwnedThread(pool, user.id, threadId);
      await clearThread(pool, user.id, threadId);
    } else {
      await pool.query(`DELETE FROM ai_chat_messages WHERE user_id = $1`, [user.id]);
      await pool.query(`DELETE FROM ai_chat_sessions WHERE user_id = $1`, [user.id]);
      await pool.query(`DELETE FROM chat_attachments WHERE user_id = $1`, [user.id]);
    }
    publishWorkspaceEvent(user.id, { resource: 'workspace', clientId });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('ai');
    return await runWithAiTelemetryContext({ userId: user.id, feature: 'chat' }, async () => {
    await enforceRateLimitAsync(req, 'ai-chat', CHAT_RATE_LIMIT);
    await enforceRateLimitKeyAsync(`ai-chat:user:${user.id}`, CHAT_RATE_LIMIT);
    await ensureDatabaseReady();

    const userId = user.id;
    const clientId = req.headers.get('x-folio-client-id') || undefined;
    const body = await readJson(req, aiChatSchema, MAX_CHAT_REQUEST_BYTES);
    const question = (body.question || '').trim();
    const scope = body.scope || 'note';

    // Chat attachments uploaded through the composer (text context + vision images).
    const loadedAttachments = await loadOwnedChatAttachments(userId, body.attachmentIds || []);
    const attachmentMeta: ChatAttachmentMeta[] = loadedAttachments.map((a) => a.meta);
    const attachmentCtx = buildChatAttachmentContext(loadedAttachments);

    if (!question && loadedAttachments.length === 0) {
      throw new ValidationError('Question is required.');
    }

    const globalAiConfig = await getAiConfigFromDb();
    const activeAiConfig = applyRequestedModel(globalAiConfig, body.model);
    const pool = getPool();

    // Which conversation this turn belongs to. Resolved server-side so a client
    // can never write into another user's thread; omitted → "All notebooks".
    const thread = body.threadId
      ? await getOwnedThread(pool, userId, body.threadId)
      : await getOrCreateThread(pool, userId, { kind: 'workspace' });
    const threadId = thread.id;
    const inNotebook = thread.kind !== 'workspace';

    // Resolve scope context from server-side data only (never trust client notes).
    let contextText = '';
    let sources: ContextSource[] = [];
    let retrievalMode: 'note' | 'rag' | 'none' = 'none';
    let openNoteContext: Awaited<ReturnType<typeof loadOwnedNoteForAi>> | null = null;

    if (scope === 'notebook' && !inNotebook) {
      throw new ValidationError('Notebook scope is only available inside a notebook chat.');
    }
    if (scope === 'note') {
      if (!body.noteId) {
        throw new ValidationError('noteId is required for note scope.');
      }
      const noteCtx = await loadOwnedNoteForAi(userId, body.noteId, pool);
      openNoteContext = noteCtx;
      const title = noteTitle(noteCtx);
      contextText = `[1] ${title} (${noteCtx.note.note_type}, noteId: ${noteCtx.note.id})\n${buildNoteContent(noteCtx)}`;
      sources = [
        {
          noteId: noteCtx.note.id,
          title,
          snippet: buildSnippet(noteCtx.note.content_md || ''),
        },
      ];
      retrievalMode = 'note';
    } else {
      // "This notebook" restricts retrieval to the thread's notebook (or Unfiled).
      const notebookFilter: NotebookFilter | undefined =
        scope === 'notebook'
          ? thread.notebook_id
            ? { notebookId: thread.notebook_id }
            : { unfiled: true }
          : undefined;
      const chunks = await retrieveRelevantChunks(
        userId,
        question || attachmentCtx.text.slice(0, 500) || 'attachment',
        activeAiConfig,
        8,
        scope === 'meetings',
        notebookFilter
      );
      if (chunks.length > 0) {
        retrievalMode = 'rag';
        sources = chunks.map((c) => ({
          noteId: c.noteId,
          title: c.title,
          snippet: buildSnippet(c.content),
        }));
        contextText = chunks
          .map((c, idx) => `[${idx + 1}] ${c.title} (${c.noteType}, ${c.folder})\n${c.content}`)
          .join('\n\n---\n\n');
      } else {
        retrievalMode = 'none';
      }

      // The note the user has open in the editor is part of their current
      // context in every scope. Verify ownership/privacy server-side and add
      // it as a numbered source when retrieval did not already include it.
      if (body.noteId) {
        const owned = await pool.query<{ is_private: boolean }>(
          `SELECT is_private FROM notes WHERE id = $1 AND user_id = $2`,
          [body.noteId, userId]
        );
        if (owned.rows[0] && !owned.rows[0].is_private) {
          try {
            openNoteContext = await loadOwnedNoteForAi(userId, body.noteId, pool);
          } catch {
            openNoteContext = null;
          }
        }
      }
      if (openNoteContext && !sources.some((s) => s.noteId === openNoteContext!.note.id)) {
        const title = noteTitle(openNoteContext);
        const num = sources.length + 1;
        sources.push({
          noteId: openNoteContext.note.id,
          title,
          snippet: buildSnippet(openNoteContext.note.content_md || ''),
        });
        const block = `[${num}] ${title} (${openNoteContext.note.note_type}, noteId: ${openNoteContext.note.id})\n${buildNoteContent(openNoteContext)}`;
        contextText = contextText ? `${contextText}\n\n---\n\n${block}` : block;
      }
    }

    // Load this thread's persisted history & running compacted summary from PostgreSQL.
    const [sessRes, msgRes] = await Promise.all([
      pool.query<{ summary: string; compacted_count: number }>(
        `SELECT summary, compacted_count FROM ai_chat_sessions WHERE thread_id = $1 AND user_id = $2`,
        [threadId, userId]
      ),
      pool.query<{ role: 'user' | 'assistant'; content: string; tool_calls: unknown }>(
        `SELECT role, content, tool_calls
         FROM ai_chat_messages
         WHERE thread_id = $1 AND user_id = $2 AND is_error = false
         ORDER BY created_at ASC`,
        [threadId, userId]
      ),
    ]);

    let conversationSummary = sessRes.rows[0]?.summary || '';
    let compactedCount = Number(sessRes.rows[0]?.compacted_count || 0);
    let compactedNow = false;

    const dbHistory: ChatTurn[] = msgRes.rows.map((r) => ({
      role: r.role,
      content:
        r.role === 'assistant'
          ? formatHistoryTurnWithTools(r.content, r.tool_calls)
          : r.content,
    }));

    const fullHistory: ChatTurn[] =
      dbHistory.length > 0
        ? dbHistory
        : Array.isArray(body.history)
        ? body.history
        : [];

    // Stored compaction state is stale: reset the counter and the summary.
    if (compactedCount > fullHistory.length) {
      compactedCount = 0;
      conversationSummary = '';
      try {
        await pool.query(
          `UPDATE ai_chat_sessions
           SET summary = '', compacted_count = 0, updated_at = now()
           WHERE thread_id = $1 AND user_id = $2`,
          [threadId, userId]
        );
      } catch (err) {
        console.error(
          '[ai/chat] failed to reset stale session state:',
          err instanceof Error ? err.message : err
        );
      }
    }

    let activeHistory = fullHistory.slice(Math.max(0, compactedCount));

    // Automatic context compaction: fold older turns into session memory.
    if (activeHistory.length > COMPACT_THRESHOLD) {
      const splitIdx = activeHistory.length - KEEP_RECENT_TURNS;
      const olderTurns = activeHistory.slice(0, splitIdx);
      const recentTurns = activeHistory.slice(splitIdx);

      const newSummary = await compactChatHistory(
        activeAiConfig,
        conversationSummary,
        olderTurns
      );
      if (newSummary) {
        conversationSummary = newSummary;
        compactedCount = compactedCount + olderTurns.length;
        activeHistory = recentTurns;
        compactedNow = true;
        try {
          await withTransaction(async (client) => {
            // Serialize compaction bookkeeping for this thread across concurrent requests.
            await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
              `folio_chat:${threadId}`,
            ]);
            await client.query(
              `INSERT INTO ai_chat_sessions (user_id, thread_id, summary, compacted_count, updated_at)
               VALUES ($1, $2, $3, $4, now())
               ON CONFLICT (thread_id) DO UPDATE SET
                 summary = EXCLUDED.summary,
                 compacted_count = EXCLUDED.compacted_count,
                 updated_at = now()`,
              [userId, threadId, conversationSummary, compactedCount]
            );
          });
        } catch (err) {
          console.error(
            '[ai/chat] failed to save compacted session:',
            err instanceof Error ? err.message : err
          );
        }
      }
    }

    // Agentic path (default): tool-calling loop with streaming events.
    if (body.agentic !== false) {
      // Web tools are only offered when a Serper key is configured (Admin
      // Console or SERPER_API_KEY). Otherwise the model never sees them.
      const webSearchCfg = await getWebSearchConfig().catch(() => ({ serperApiKey: '', serperApiKeys: [] as string[] }));
      const webToolsEnabled =
        (Boolean(webSearchCfg.serperApiKey) || (webSearchCfg.serperApiKeys?.length ?? 0) > 0) &&
        !isServiceDisabled(user, 'web_search');
      // Hide tools the user's account cannot use (service revoked) or the
      // client explicitly disabled.
      const serviceHiddenTools: string[] = [];
      if (isServiceDisabled(user, 'web_search')) serviceHiddenTools.push('web_search', 'fetch_web_page');
      if (isServiceDisabled(user, 'study')) serviceHiddenTools.push('list_flashcards', 'add_flashcards');
      const tools = getActiveToolDefinitions({
        disabled: [...(body.disabledTools || []), ...serviceHiddenTools],
        webTools: webToolsEnabled,
      });
      // Web results become numbered citation sources appended after note sources,
      // deduplicated by URL so repeated searches keep stable numbers.
      // Also track URLs explicitly provided by the user or returned by web_search
      // so prompt-injected URLs in notes/attachments require explicit approval (F-10).
      const trustedWebUrls = new Set<string>(extractUrlsFromText(question));
      const webSourceByUrl = new Map<string, number>();
      const registerWebSources = (incoming: AgentWebSource[]): number[] =>
        incoming.map((src) => {
          if (src.via === 'search') {
            const norm = normalizeTrustedUrl(src.url);
            if (norm) trustedWebUrls.add(norm);
          }
          const existing = webSourceByUrl.get(src.url);
          if (existing) return existing;
          const num = sources.length + 1;
          sources.push({ noteId: '', title: src.title, snippet: src.snippet, url: src.url });
          webSourceByUrl.set(src.url, num);
          return num;
        });
      const agentMessages = buildAgentMessages({
        config: activeAiConfig,
        question,
        contextText,
        history: activeHistory,
        conversationSummary,
        attachmentContext: attachmentCtx.text,
        imageDataUrls: attachmentCtx.images,
        notebookName: inNotebook ? thread.title : undefined,
        activeNoteId: openNoteContext?.note.id,
        webTools: webToolsEnabled,
      });
      // Inside a notebook chat the tools default to that notebook (or Unfiled).
      const serperOverride = webToolsEnabled ? getSerperEndpointOverride() : null;
      const ctx: AgentToolContext = {
        userId,
        user,
        notebook: inNotebook ? { id: thread.notebook_id, name: thread.title } : null,
        registerWebSources,
        webSearch: webToolsEnabled
          ? {
              apiKey: webSearchCfg.serperApiKey,
              apiKeys: webSearchCfg.serperApiKeys,
              ...(serperOverride ? serperOverride : {}),
            }
          : null,
      };
      // Approval ids created during this run, linked to the persisted message below.
      const createdApprovalIds: string[] = [];
      const requestApproval = async (call: {
        id: string;
        name: string;
        arguments: Record<string, unknown>;
      }) => {
        const needsWriteApproval = toolRequiresApproval(call.name);
        const needsFetchApproval =
          call.name === 'fetch_web_page' &&
          fetchUrlRequiresApproval(call.arguments?.url, trustedWebUrls);
        if (!needsWriteApproval && !needsFetchApproval) return null;
        // Pre-approval check: an unconfirmed non-empty delete, a missing or
        // private target, or an impossible find/replace is NOT turned into an
        // approval card — the tool runs right away and returns its guard error
        // to the model so it can correct itself.
        let prepared: Awaited<ReturnType<typeof prepareAgentApproval>>;
        try {
          prepared = await prepareAgentApproval(call.name, call.arguments || {}, { userId, user });
        } catch (err) {
          console.warn(
            '[ai/chat] approval precheck failed:',
            err instanceof Error ? err.message : err
          );
          // Fail closed: never skip approval because the precheck crashed.
          prepared = { kind: 'approval', preview: null };
        }
        if (prepared.kind === 'skip') return null;
        const pending = await createPendingApproval({
          userId,
          toolCallId: call.id,
          toolName: call.name,
          args: call.arguments || {},
          preview: prepared.preview,
        });
        createdApprovalIds.push(pending.approvalId);
        return pending;
      };

      const persistResult = async (result: AgentRunResult): Promise<void> => {
        if (!result.text.trim() && result.toolCalls.length === 0) return;
        const citations = extractCitations(result.text, sources);
        const insertable = result.text ? `\n\n## AI Note\n${result.text}` : null;
        const messageId = await persistChatExchange(
          userId,
          threadId,
          question,
          result.text,
          citations,
          insertable,
          clientId,
          result.toolCalls,
          result.thinking,
          attachmentMeta
        );
        await linkApprovalsToMessage(userId, createdApprovalIds, messageId);
      };

      if (body.stream) {
        // Start the generator and pull the first event before committing to an SSE
        // response so immediate upstream failures can still return a JSON error.
        const runController = new AbortController();
        const onReqAbort = () => runController.abort();
        if (req.signal.aborted) runController.abort();
        else req.signal.addEventListener('abort', onReqAbort, { once: true });

        const iterator = runAgentChatEvents({
          config: activeAiConfig,
          messages: agentMessages,
          tools,
          ctx,
          signal: runController.signal,
          requestApproval,
        });

        let first: IteratorResult<AgentSseEvent, AgentRunResult>;
        try {
          first = await iterator.next();
        } catch (err) {
          req.signal.removeEventListener('abort', onReqAbort);
          if (err instanceof AgentRunError) {
            return NextResponse.json({ error: err.message }, { status: err.status });
          }
          throw err;
        }

        if (first.done) {
          req.signal.removeEventListener('abort', onReqAbort);
          const result = first.value;
          if (result.cancelled) {
            return NextResponse.json({ error: 'Request was cancelled.' }, { status: 499 });
          }
          if (result.error) {
            await persistResult(result);
            return NextResponse.json(
              { error: result.error },
              { status: result.status || 502 }
            );
          }
          if (result.truncated && !result.text.trim()) {
            await persistResult(result);
            return NextResponse.json({ error: TRUNCATED_AGENT_ERROR }, { status: 502 });
          }
          if (!result.text.trim() && !result.thinking && result.toolCalls.length === 0) {
            return NextResponse.json(
              { error: 'The AI endpoint returned an empty completion.' },
              { status: 502 }
            );
          }
          // Unreachable in practice (output always yields an event first), but keep
          // a valid SSE response if the runner ever returns content without events.
          const citations = extractCitations(result.text, sources);
          const insertable = result.text ? `\n\n## AI Note\n${result.text}` : null;
          await persistChatExchange(
            userId,
            threadId,
            question,
            result.text,
            citations,
            insertable,
            clientId,
            result.toolCalls,
            result.thinking,
            attachmentMeta
          );
          const encoder = new TextEncoder();
          const simpleStream = new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(sseFrame({ type: 'status' })));
              if (result.text) {
                controller.enqueue(encoder.encode(sseFrame({ type: 'delta', text: result.text })));
              }
              if (result.thinking) {
                controller.enqueue(
                  encoder.encode(sseFrame({ type: 'thinking', text: result.thinking }))
                );
              }
              controller.enqueue(
                encoder.encode(
                  sseFrame({
                    type: 'done',
                    text: result.text,
                    citations,
                    insertable,
                    retrievalMode,
                    compactedCount,
                    compactedNow,
                    toolCalls: publicToolCalls(result.toolCalls),
                    thinking: result.thinking,
                    ...(result.uiActions && result.uiActions.length > 0
                      ? { uiActions: result.uiActions }
                      : {}),
                  } as AgentSseEvent)
                )
              );
              controller.close();
            },
          });
          return new Response(simpleStream, { headers: sseHeaders() });
        }

        const encoder = new TextEncoder();
        let clientCancelled = false;

        const sseStream = new ReadableStream({
          async start(controller) {
            const safeEnqueue = (event: AgentSseEvent) => {
              if (clientCancelled) return;
              try {
                controller.enqueue(encoder.encode(sseFrame(event)));
              } catch {
                clientCancelled = true;
                runController.abort();
              }
            };

            let result: AgentRunResult | undefined;
            let failure: string | null = null;
            try {
              safeEnqueue({ type: 'status' });
              let current: IteratorResult<AgentSseEvent, AgentRunResult> = first;
              while (!current.done) {
                safeEnqueue(current.value);
                current = await iterator.next();
              }
              result = current.value;
            } catch (err) {
              if (!(err instanceof AgentRunError)) {
                console.error(
                  '[ai/chat] agent stream failed:',
                  err instanceof Error ? err.message : err
                );
              }
              failure =
                err instanceof AgentRunError
                  ? err.message
                  : 'AI stream was interrupted. Please try again.';
            } finally {
              req.signal.removeEventListener('abort', onReqAbort);
            }

            try {
              if (clientCancelled || (result?.cancelled && !failure)) {
                // Client disconnected or request aborted: keep partial output quietly.
                if (result) await persistResult(result);
              } else if (failure) {
                if (result) await persistResult(result);
                safeEnqueue({ type: 'error', error: failure });
              } else if (result?.error) {
                await persistResult(result);
                safeEnqueue({ type: 'error', error: result.error });
              } else if (result) {
                if (result.truncated && !result.text.trim()) {
                  await persistResult(result);
                  safeEnqueue({ type: 'error', error: TRUNCATED_AGENT_ERROR });
                } else {
                  const citations = extractCitations(result.text, sources);
                  const insertable = result.text ? `\n\n## AI Note\n${result.text}` : null;
                  const toolCalls = publicToolCalls(result.toolCalls);
                  const assistantMessageId = await persistChatExchange(
                    userId,
                    threadId,
                    question,
                    result.text,
                    citations,
                    insertable,
                    clientId,
                    result.toolCalls,
                    result.thinking,
                    attachmentMeta
                  );
                  await linkApprovalsToMessage(userId, createdApprovalIds, assistantMessageId);
                  safeEnqueue({
                    type: 'done',
                    text: result.text,
                    citations,
                    insertable,
                    retrievalMode,
                    compactedCount,
                    compactedNow,
                    toolCalls,
                    assistantMessageId,
                    thinking: result.thinking,
                    ...(result.uiActions && result.uiActions.length > 0
                      ? { uiActions: result.uiActions }
                      : {}),
                  });
                }
              }
            } catch (err) {
              if (!clientCancelled) {
                console.error(
                  '[ai/chat] agent stream completion failed:',
                  err instanceof Error ? err.message : err
                );
                safeEnqueue({
                  type: 'error',
                  error: 'AI stream was interrupted. Please try again.',
                });
              }
            } finally {
              try {
                controller.close();
              } catch {
                // controller may already be closed/cancelled
              }
            }
          },
          cancel() {
            clientCancelled = true;
            runController.abort();
          },
        });

        return new Response(sseStream, { headers: sseHeaders() });
      }

      // Non-streaming agentic JSON response.
      try {
        const result = await runAgentChat({
          config: activeAiConfig,
          messages: agentMessages,
          tools,
          ctx,
          signal: req.signal,
          requestApproval,
        });
        if (result.error) {
          await persistResult(result);
          return NextResponse.json(
            { error: result.error },
            { status: result.status || 502 }
          );
        }
        if (result.cancelled) {
          return NextResponse.json({ error: 'Request was cancelled.' }, { status: 499 });
        }
        if (result.truncated && !result.text.trim()) {
          await persistResult(result);
          return NextResponse.json({ error: TRUNCATED_AGENT_ERROR }, { status: 502 });
        }
        if (!result.text.trim() && !result.thinking && result.toolCalls.length === 0) {
          return NextResponse.json(
            { error: 'The AI endpoint returned an empty completion.' },
            { status: 502 }
          );
        }
        const citations = extractCitations(result.text, sources);
        const insertable = result.text ? `\n\n## AI Note\n${result.text}` : null;
        const assistantMessageId = await persistChatExchange(
          userId,
          threadId,
          question,
          result.text,
          citations,
          insertable,
          clientId,
          result.toolCalls,
          result.thinking,
          attachmentMeta
        );
        await linkApprovalsToMessage(userId, createdApprovalIds, assistantMessageId);
        return NextResponse.json({
          text: result.text,
          citations,
          insertable,
          retrievalMode,
          compactedCount,
          compactedNow,
          toolCalls: publicToolCalls(result.toolCalls),
          assistantMessageId,
          thinking: result.thinking,
          ...(result.uiActions && result.uiActions.length > 0
            ? { uiActions: result.uiActions }
            : {}),
        });
      } catch (err) {
        if (err instanceof AgentRunError) {
          return NextResponse.json({ error: err.message }, { status: err.status });
        }
        throw err;
      }
    }

    // Plain (non-agentic) path: preserved as-is for existing clients.
    if (body.stream) {
      const opened = await openOpenAICompatibleStream(
        activeAiConfig,
        question,
        contextText,
        undefined,
        activeHistory,
        conversationSummary,
        {
          signal: req.signal,
          attachmentContext: attachmentCtx.text,
          imageDataUrls: attachmentCtx.images,
        }
      );

      if (!opened.ok || !opened.response) {
        return NextResponse.json(
          { error: opened.error || 'AI endpoint failed.' },
          { status: opened.status || 502 }
        );
      }

      const upstream = opened.response;
      const contentType = upstream.headers.get('content-type') || '';

      // Upstream ignored stream:true and returned JSON directly -> emit as SSE.
      if (contentType.includes('application/json')) {
        let data: {
          choices?: Array<{ message?: { content?: string }; text?: string }>;
          message?: { content?: string };
        } = {};
        try {
          data = (await upstream.json()) as typeof data;
        } catch {
          return NextResponse.json(
            { error: 'The AI endpoint returned an invalid response.' },
            { status: 502 }
          );
        }
        const fullText =
          data.choices?.[0]?.message?.content?.trim() ||
          data.choices?.[0]?.text?.trim() ||
          data.message?.content?.trim() ||
          '';
        if (!fullText) {
          return NextResponse.json(
            { error: 'The AI endpoint returned an empty completion.' },
            { status: 502 }
          );
        }
        const citations = extractCitations(fullText, sources);
        const insertable = `\n\n## AI Note\n${fullText}`;
        await persistChatExchange(
          userId,
          threadId,
          question,
          fullText,
          citations,
          insertable,
          clientId,
          undefined,
          undefined,
          attachmentMeta
        );

        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: 'delta', text: fullText })}\n\n`)
            );
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  type: 'done',
                  text: fullText,
                  citations,
                  insertable,
                  retrievalMode,
                  compactedCount,
                  compactedNow,
                })}\n\n`
              )
            );
            controller.close();
          },
        });
        return new Response(stream, { headers: sseHeaders() });
      }

      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      const upstreamReader = upstream.body?.getReader();
      let clientCancelled = false;

      const sseStream = new ReadableStream({
        async start(controller) {
          let fullText = '';
          let buffer = '';
          const reader = upstreamReader;

          const safeEnqueue = (chunk: string) => {
            if (clientCancelled) return;
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              clientCancelled = true;
            }
          };

          if (!reader) {
            safeEnqueue(
              `data: ${JSON.stringify({ type: 'error', error: 'Empty response stream.' })}\n\n`
            );
            try {
              controller.close();
            } catch {
              // already closed
            }
            return;
          }

          try {
            while (!clientCancelled) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });

              const lines = buffer.split('\n');
              buffer = lines.pop() ?? '';

              for (const rawLine of lines) {
                if (clientCancelled) break;
                const line = rawLine.trim();
                if (!line) continue;

                let jsonStr = line;
                if (line.startsWith('data:')) {
                  jsonStr = line.slice(5).trim();
                }
                if (!jsonStr || jsonStr === '[DONE]') continue;

                try {
                  const parsed = JSON.parse(jsonStr) as {
                    choices?: Array<{
                      delta?: { content?: string };
                      message?: { content?: string };
                      text?: string;
                    }>;
                    message?: { content?: string };
                  };
                  const delta =
                    parsed.choices?.[0]?.delta?.content ??
                    parsed.choices?.[0]?.text ??
                    parsed.message?.content ??
                    '';
                  if (delta) {
                    fullText += delta;
                    safeEnqueue(`data: ${JSON.stringify({ type: 'delta', text: delta })}\n\n`);
                  }
                } catch {
                  // Skip non-JSON keepalive comments
                }
              }
            }

            if (clientCancelled) {
              // Client disconnected: keep whatever was generated, but do not emit.
              if (fullText.trim()) {
                const citations = extractCitations(fullText, sources);
                await persistChatExchange(
                  userId,
                  threadId,
                  question,
                  fullText,
                  citations,
                  `\n\n## AI Note\n${fullText}`,
                  clientId,
                  undefined,
                  undefined,
                  attachmentMeta
                );
              }
              return;
            }

            const citations = extractCitations(fullText, sources);
            const insertable = fullText ? `\n\n## AI Note\n${fullText}` : null;
            await persistChatExchange(
              userId,
              threadId,
              question,
              fullText,
              citations,
              insertable,
              clientId,
              undefined,
              undefined,
              attachmentMeta
            );

            safeEnqueue(
              `data: ${JSON.stringify({
                type: 'done',
                text: fullText,
                citations,
                insertable,
                retrievalMode,
                compactedCount,
                compactedNow,
              })}\n\n`
            );
          } catch (err) {
            if (!clientCancelled) {
              console.error(
                '[ai/chat] stream interrupted:',
                err instanceof Error ? err.message : err
              );
              safeEnqueue(
                `data: ${JSON.stringify({
                  type: 'error',
                  error: 'AI stream was interrupted. Please try again.',
                })}\n\n`
              );
            }
          } finally {
            try {
              controller.close();
            } catch {
              // controller may already be closed/cancelled
            }
          }
        },
        cancel() {
          clientCancelled = true;
          return upstreamReader?.cancel().catch(() => undefined);
        },
      });

      return new Response(sseStream, { headers: sseHeaders() });
    }

    // Standard non-streaming JSON response (plain path).
    const remote = await requestOpenAICompatible(
      activeAiConfig,
      question,
      contextText,
      undefined,
      activeHistory,
      conversationSummary,
      {
        signal: req.signal,
        attachmentContext: attachmentCtx.text,
        imageDataUrls: attachmentCtx.images,
      }
    );
    if (!remote.ok || !remote.text) {
      return NextResponse.json(
        { error: remote.error || 'AI endpoint failed.' },
        { status: remote.status || 502 }
      );
    }

    const citations = extractCitations(remote.text, sources);
    const insertable = `\n\n## AI Note\n${remote.text}`;
    await persistChatExchange(
      userId,
      threadId,
      question,
      remote.text,
      citations,
      insertable,
      clientId,
      undefined,
      undefined,
      attachmentMeta
    );

    return NextResponse.json({
      text: remote.text,
      citations,
      insertable,
      retrievalMode,
      compactedCount,
      compactedNow,
    });
    });
  } catch (err) {
    return apiError(err);
  }
}
