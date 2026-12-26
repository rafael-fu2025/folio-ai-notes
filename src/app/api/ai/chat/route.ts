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
import { retrieveRelevantChunks } from '@/lib/ai/rag';
import {
  AgentRunError,
  buildAgentMessages,
  runAgentChat,
  runAgentChatEvents,
  type AgentRunResult,
} from '@/lib/ai/agentRunner';
import { getActiveToolDefinitions } from '@/lib/ai/agentTools';
import type {
  AgentSseEvent,
  AgentToolCallInfo,
  AgentToolContext,
} from '@/lib/ai/agentTypes';
import { requireUser } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import {
  apiError,
  assertSameOrigin,
  readJson,
  ValidationError,
} from '@/lib/api';
import { aiChatSchema } from '@/lib/validation';
import { loadOwnedNoteForAi } from '@/lib/ownership';
import { buildNoteContent, noteTitle } from '@/lib/ai/noteContext';
import { enforceRateLimit } from '@/lib/rateLimit';
import { loadOwnedChatAttachments } from '@/lib/chatAttachmentStore';
import { applyRequestedModel } from '@/lib/modelOptions';
import {
  buildChatAttachmentContext,
} from '@/lib/ai/chatAttachmentContext';
import type { ChatAttachmentMeta } from '@/lib/chatAttachments';

export const dynamic = 'force-dynamic';

const COMPACT_THRESHOLD = 10;
const KEEP_RECENT_TURNS = 6;
const MAX_CHAT_REQUEST_BYTES = 1_000_000;
const CHAT_RATE_LIMIT = { max: 120, windowMs: 60_000 };
const TRUNCATED_AGENT_ERROR =
  'The assistant reached the tool-call limit before producing an answer. Please try again or ask a narrower question.';

function buildSnippet(content: string): string {
  const clean = content
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/[`*>[\]]/g, '')
    .trim();
  return clean.slice(0, 160) || 'Empty note';
}

interface ContextSource {
  noteId: string;
  title: string;
  snippet: string;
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
    }));
}

/** Normalize tool calls for SSE/JSON output: settled status values only. */
function publicToolCalls(calls: AgentToolCallInfo[]): AgentToolCallInfo[] {
  return calls.map((call) => {
    const isError = Boolean(call.error) || call.status === 'error';
    return {
      id: call.id,
      name: call.name,
      arguments: call.arguments || {},
      output: call.output,
      durationMs: call.durationMs,
      error: isError,
      status: isError ? 'error' : 'complete',
    };
  });
}

function sseFrame(event: AgentSseEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

async function persistChatExchange(
  userId: string,
  userQuestion: string,
  assistantText: string,
  citations: AiCitation[],
  insertable: string | null,
  clientId?: string,
  toolCalls?: AgentToolCallInfo[],
  thinking?: string,
  attachments?: ChatAttachmentMeta[]
): Promise<void> {
  try {
    await ensureDatabaseReady();
    const pool = getPool();
    await pool.query(
      `INSERT INTO ai_chat_messages (user_id, role, content, citations, insertable, is_error, attachments)
       VALUES ($1, 'user', $2, '[]'::jsonb, NULL, false, $3::jsonb)`,
      [userId, userQuestion, JSON.stringify(attachments ?? [])]
    );
    const hasToolCalls = Boolean(toolCalls && toolCalls.length > 0);
    if (assistantText.trim() || hasToolCalls) {
      await pool.query(
        `INSERT INTO ai_chat_messages (user_id, role, content, citations, insertable, is_error, tool_calls, thinking)
         VALUES ($1, 'assistant', $2, $3::jsonb, $4, false, $5::jsonb, $6)`,
        [
          userId,
          assistantText,
          JSON.stringify(citations),
          insertable,
          JSON.stringify(toolCalls ?? []),
          thinking ?? '',
        ]
      );
    }
    publishWorkspaceEvent(userId, { resource: 'workspace', clientId });
  } catch (err) {
    // Non-fatal if DB persistence fails during streaming
    console.error('[ai/chat] failed to persist chat exchange:', err instanceof Error ? err.message : err);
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
    enforceRateLimit(req, 'ai-chat-delete', CHAT_RATE_LIMIT);
    await ensureDatabaseReady();
    const clientId = req.headers.get('x-folio-client-id') || undefined;
    const pool = getPool();
    await pool.query(`DELETE FROM ai_chat_messages WHERE user_id = $1`, [user.id]);
    await pool.query(`DELETE FROM ai_chat_sessions WHERE user_id = $1`, [user.id]);
    await pool.query(`DELETE FROM chat_attachments WHERE user_id = $1`, [user.id]);
    publishWorkspaceEvent(user.id, { resource: 'workspace', clientId });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireUser();
    enforceRateLimit(req, 'ai-chat', CHAT_RATE_LIMIT);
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

    // Resolve scope context from server-side data only (never trust client notes).
    let contextText = '';
    let sources: ContextSource[] = [];
    let retrievalMode: 'note' | 'rag' | 'none' = 'none';

    if (scope === 'note') {
      if (!body.noteId) {
        throw new ValidationError('noteId is required for note scope.');
      }
      const noteCtx = await loadOwnedNoteForAi(userId, body.noteId, pool);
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
      const chunks = await retrieveRelevantChunks(
        userId,
        question || attachmentCtx.text.slice(0, 500) || 'attachment',
        activeAiConfig,
        8,
        scope === 'meetings'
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
    }

    // Load persisted chat history & running compacted summary from PostgreSQL.
    const [sessRes, msgRes] = await Promise.all([
      pool.query<{ summary: string; compacted_count: number }>(
        `SELECT summary, compacted_count FROM ai_chat_sessions WHERE user_id = $1`,
        [userId]
      ),
      pool.query<{ role: 'user' | 'assistant'; content: string }>(
        `SELECT role, content
         FROM ai_chat_messages
         WHERE user_id = $1 AND is_error = false
         ORDER BY created_at ASC`,
        [userId]
      ),
    ]);

    let conversationSummary = sessRes.rows[0]?.summary || '';
    let compactedCount = Number(sessRes.rows[0]?.compacted_count || 0);
    let compactedNow = false;

    const dbHistory: ChatTurn[] = msgRes.rows.map((r) => ({
      role: r.role,
      content: r.content,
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
           WHERE user_id = $1`,
          [userId]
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
            // Serialize compaction bookkeeping for this user across concurrent requests.
            await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
              `folio_chat:${userId}`,
            ]);
            await client.query(
              `INSERT INTO ai_chat_sessions (user_id, summary, compacted_count, updated_at)
               VALUES ($1, $2, $3, now())
               ON CONFLICT (user_id) DO UPDATE SET
                 summary = EXCLUDED.summary,
                 compacted_count = EXCLUDED.compacted_count,
                 updated_at = now()`,
              [userId, conversationSummary, compactedCount]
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
      const tools = getActiveToolDefinitions({ disabled: body.disabledTools });
      const agentMessages = buildAgentMessages({
        config: activeAiConfig,
        question,
        contextText,
        history: activeHistory,
        conversationSummary,
        attachmentContext: attachmentCtx.text,
        imageDataUrls: attachmentCtx.images,
      });
      const ctx: AgentToolContext = { userId, user };

      const persistResult = async (result: AgentRunResult): Promise<void> => {
        if (!result.text.trim() && result.toolCalls.length === 0) return;
        const citations = extractCitations(result.text, sources);
        const insertable = result.text ? `\n\n## AI Note\n${result.text}` : null;
        await persistChatExchange(
          userId,
          question,
          result.text,
          citations,
          insertable,
          clientId,
          result.toolCalls,
          result.thinking,
          attachmentMeta
        );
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
                  await persistChatExchange(
                    userId,
                    question,
                    result.text,
                    citations,
                    insertable,
                    clientId,
                    result.toolCalls,
                    result.thinking,
                    attachmentMeta
                  );
                  safeEnqueue({
                    type: 'done',
                    text: result.text,
                    citations,
                    insertable,
                    retrievalMode,
                    compactedCount,
                    compactedNow,
                    toolCalls,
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
        await persistChatExchange(
          userId,
          question,
          result.text,
          citations,
          insertable,
          clientId,
          result.toolCalls,
          result.thinking,
          attachmentMeta
        );
        return NextResponse.json({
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
  } catch (err) {
    return apiError(err);
  }
}
