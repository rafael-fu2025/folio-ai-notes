import { NextResponse } from 'next/server';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { AiCitation, AiConfig, Note } from '@/lib/types';
import {
  ChatTurn,
  compactChatHistory,
  openOpenAICompatibleStream,
  requestOpenAICompatible,
} from '@/lib/ai/provider';
import { retrieveRelevantChunks } from '@/lib/ai/rag';
import { getCurrentUserId } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';

export const dynamic = 'force-dynamic';

const COMPACT_THRESHOLD = 10;
const KEEP_RECENT_TURNS = 6;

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

async function persistChatExchange(
  userId: string,
  userQuestion: string,
  assistantText: string,
  citations: AiCitation[],
  insertable: string | null,
  clientId?: string
): Promise<void> {
  try {
    await ensureDatabaseReady();
    const pool = getPool();
    await pool.query(
      `INSERT INTO ai_chat_messages (user_id, role, content, citations, insertable, is_error)
       VALUES ($1, 'user', $2, '[]'::jsonb, NULL, false)`,
      [userId, userQuestion]
    );
    if (assistantText.trim()) {
      await pool.query(
        `INSERT INTO ai_chat_messages (user_id, role, content, citations, insertable, is_error)
         VALUES ($1, 'assistant', $2, $3::jsonb, $4, false)`,
        [userId, assistantText, JSON.stringify(citations), insertable]
      );
    }
    publishWorkspaceEvent(userId, { resource: 'workspace', clientId });
  } catch {
    // Non-fatal if DB persistence fails during streaming
  }
}

export async function DELETE(req: Request) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const clientId = req.headers.get('x-folio-client-id') || undefined;
    const pool = getPool();
    await pool.query(`DELETE FROM ai_chat_messages WHERE user_id = $1`, [userId]);
    await pool.query(`DELETE FROM ai_chat_sessions WHERE user_id = $1`, [userId]);
    publishWorkspaceEvent(userId, { resource: 'workspace', clientId });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Failed to clear AI chat history.' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const clientId = req.headers.get('x-folio-client-id') || undefined;
    const globalAiConfig = await getAiConfigFromDb();
    const body = (await req.json()) as {
      question: string;
      scope: 'note' | 'meetings' | 'all';
      scopeNotes: Note[];
      aiConfig: AiConfig;
      history?: ChatTurn[];
      stream?: boolean;
    };

    if (body.scope === 'note' && body.scopeNotes?.[0]?.isPrivate) {
      return NextResponse.json(
        {
          error:
            'This note is privacy-locked and hidden from AI. Unlock it in the note header to ask questions about it.',
        },
        { status: 403 }
      );
    }

    const question = (body.question || '').trim();
    if (!question) {
      return NextResponse.json({ error: 'Question cannot be empty.' }, { status: 400 });
    }

    const scopeNotes = Array.isArray(body.scopeNotes) ? body.scopeNotes : [];

    // Load persisted chat history & running compacted summary from PostgreSQL
    const pool = getPool();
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

    if (compactedCount > fullHistory.length) {
      compactedCount = 0;
    }

    let activeHistory = fullHistory.slice(compactedCount);

    // Automatic Context Compaction: fold older turns into session memory once uncompacted turns > 10
    if (activeHistory.length > COMPACT_THRESHOLD) {
      const splitIdx = activeHistory.length - KEEP_RECENT_TURNS;
      const olderTurns = activeHistory.slice(0, splitIdx);
      const recentTurns = activeHistory.slice(splitIdx);

      const newSummary = await compactChatHistory(
        globalAiConfig,
        conversationSummary,
        olderTurns
      );
      if (newSummary) {
        conversationSummary = newSummary;
        compactedCount = compactedCount + olderTurns.length;
        activeHistory = recentTurns;
        compactedNow = true;
        await pool.query(
          `INSERT INTO ai_chat_sessions (user_id, summary, compacted_count, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (user_id) DO UPDATE SET
             summary = EXCLUDED.summary,
             compacted_count = EXCLUDED.compacted_count,
             updated_at = now()`,
          [userId, conversationSummary, compactedCount]
        );
      }
    }

    let contextText = '';
    let sources: ContextSource[] = [];
    let retrievalMode: 'note' | 'rag' | 'fallback' = 'note';

    if (body.scope === 'all' || body.scope === 'meetings') {
      try {
        const chunks = await retrieveRelevantChunks(
          userId,
          question,
          globalAiConfig,
          8,
          body.scope === 'meetings'
        );
        if (chunks.length > 0) {
          retrievalMode = 'rag';
          sources = chunks.map((c) => ({
            noteId: c.noteId,
            title: c.title,
            snippet: buildSnippet(c.content),
          }));
          contextText = chunks
            .map(
              (c, idx) =>
                `[${idx + 1}] ${c.title} (${c.noteType}, ${c.folder})\n${c.content}`
            )
            .join('\n\n---\n\n');
        }
      } catch {
        // Fall through to client scopeNotes if DB/RAG unavailable
      }
    }

    if (!contextText && scopeNotes.length > 0) {
      retrievalMode = body.scope === 'all' ? 'fallback' : 'note';
      sources = scopeNotes.map((n) => ({
        noteId: n.id,
        title: n.title || 'Untitled',
        snippet: buildSnippet(n.content),
      }));
      contextText = scopeNotes
        .map((n, idx) => {
          const transcriptBlock =
            n.transcript && n.transcript.length > 0
              ? `\nTranscript:\n${n.transcript.map((t) => `[${t.time}] ${t.speaker}: ${t.text}`).join('\n')}`
              : '';
          return `[${idx + 1}] ${n.title || 'Untitled'} (${n.type}, ${n.folder})\n${n.content}${transcriptBlock}`;
        })
        .join('\n\n---\n\n');
    }

    // Streaming SSE response when requested
    if (body.stream) {
      const opened = await openOpenAICompatibleStream(
        globalAiConfig,
        question,
        contextText,
        undefined,
        activeHistory,
        conversationSummary
      );

      if (!opened.ok || !opened.response) {
        return NextResponse.json(
          { error: opened.error || 'AI endpoint failed.' },
          { status: opened.status || 502 }
        );
      }

      const upstream = opened.response;
      const contentType = upstream.headers.get('content-type') || '';

      // If upstream ignored stream:true and returned JSON directly, emit it cleanly as SSE
      if (contentType.includes('application/json')) {
        const data = (await upstream.json()) as {
          choices?: Array<{ message?: { content?: string }; text?: string }>;
          message?: { content?: string };
        };
        const fullText =
          data.choices?.[0]?.message?.content?.trim() ||
          data.choices?.[0]?.text?.trim() ||
          data.message?.content?.trim() ||
          '';
        const citations = extractCitations(fullText, sources);
        const insertable = fullText ? `\n\n## AI Note\n${fullText}` : null;
        await persistChatExchange(userId, question, fullText, citations, insertable, clientId);

        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            if (fullText) {
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ type: 'delta', text: fullText })}\n\n`)
              );
            }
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
        return new Response(stream, {
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          },
        });
      }

      const encoder = new TextEncoder();
      const decoder = new TextDecoder();

      const sseStream = new ReadableStream({
        async start(controller) {
          let fullText = '';
          let buffer = '';
          const reader = upstream.body?.getReader();

          if (!reader) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: 'error', error: 'Empty response stream.' })}\n\n`
              )
            );
            controller.close();
            return;
          }

          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });

              const lines = buffer.split('\n');
              buffer = lines.pop() ?? '';

              for (const rawLine of lines) {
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
                    controller.enqueue(
                      encoder.encode(`data: ${JSON.stringify({ type: 'delta', text: delta })}\n\n`)
                    );
                  }
                } catch {
                  // Skip non-JSON keepalive comments
                }
              }
            }

            const citations = extractCitations(fullText, sources);
            const insertable = fullText ? `\n\n## AI Note\n${fullText}` : null;
            await persistChatExchange(userId, question, fullText, citations, insertable, clientId);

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
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Stream interrupted.';
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: 'error', error: msg })}\n\n`)
            );
          } finally {
            controller.close();
          }
        },
      });

      return new Response(sseStream, {
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        },
      });
    }

    // Standard non-streaming JSON response
    const remote = await requestOpenAICompatible(
      globalAiConfig,
      question,
      contextText,
      undefined,
      activeHistory,
      conversationSummary
    );
    if (!remote.ok || !remote.text) {
      return NextResponse.json(
        { error: remote.error || 'AI endpoint failed.' },
        { status: remote.status || 502 }
      );
    }

    const citations = extractCitations(remote.text, sources);
    const insertable = `\n\n## AI Note\n${remote.text}`;
    await persistChatExchange(userId, question, remote.text, citations, insertable, clientId);

    return NextResponse.json({
      text: remote.text,
      citations,
      insertable,
      retrievalMode,
      compactedCount,
      compactedNow,
    });
  } catch {
    return NextResponse.json({ error: 'Invalid AI chat request payload.' }, { status: 400 });
  }
}
