import { NextResponse } from 'next/server';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { applyRequestedModel } from '@/lib/modelOptions';
import { openOpenAICompatibleStream } from '@/lib/ai/provider';
import { runWithAiTelemetryContext } from '@/lib/ai/telemetry';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson, ValidationError } from '@/lib/api';
import { aiLiveNoteSchema } from '@/lib/validation';
import { loadOwnedNoteForAi } from '@/lib/ownership';
import { buildLiveNotePrompt, extractOpenAiText } from '@/lib/ai/liveNote';
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

function sseFrame(event: { type: 'delta' | 'done' | 'error'; text?: string; error?: string }): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function sseHeaders(): Record<string, string> {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  };
}

interface UpstreamChunk {
  choices?: Array<{
    delta?: { content?: unknown };
    message?: { content?: unknown };
    text?: unknown;
  }>;
  message?: { content?: unknown };
}

function chunkText(parsed: UpstreamChunk): string {
  const choice = parsed.choices?.[0];
  return (
    extractOpenAiText(choice?.delta?.content) ||
    extractOpenAiText(choice?.message?.content) ||
    extractOpenAiText(choice?.text) ||
    extractOpenAiText(parsed.message?.content)
  );
}

/**
 * Live note builder: streams a Markdown fragment to append to the note while
 * live transcription is still running. Each call sees the current client note
 * draft (including previously streamed notes) and the server-loaded transcript
 * so only new information is appended.
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('ai');
    await enforceUserAndIpRateLimitAsync(req, user.id, 'ai-live-note', { max: 120, windowMs: 60_000 });

    const body = await readJson(req, aiLiveNoteSchema, 8_500_000);
    // Ownership + privacy lock enforced; foreign/missing -> 404, private -> 403.
    const noteCtx = await loadOwnedNoteForAi(user.id, body.noteId);
    if (!noteCtx.transcript || noteCtx.transcript.length === 0) {
      throw new ValidationError('No transcript segments yet.');
    }

    const aiConfig = applyRequestedModel(await getAiConfigFromDb(), body.model);
    const prompt = buildLiveNotePrompt({
      title: noteCtx.note.title,
      existingContent:
        body.content !== undefined ? body.content : noteCtx.note.content_md || '',
      transcript: noteCtx.transcript,
    });

    const opened = await runWithAiTelemetryContext({ userId: user.id, feature: 'live-note' }, () =>
      openOpenAICompatibleStream(
        aiConfig,
        prompt.user,
        prompt.context,
        prompt.system,
        undefined,
        undefined,
        { signal: req.signal, maxTokens: 1024 }
      )
    );
    if (!opened.ok || !opened.response) {
      return NextResponse.json(
        { error: opened.error || 'Live AI notes failed.' },
        { status: opened.status || 502 }
      );
    }

    const upstream = opened.response;
    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    const encoder = new TextEncoder();

    // Some OpenAI-compatible endpoints ignore stream:true and return a single JSON body.
    if (contentType.includes('application/json')) {
      let parsed: UpstreamChunk = {};
      try {
        parsed = (await upstream.json()) as UpstreamChunk;
      } catch {
        return NextResponse.json(
          { error: 'The AI endpoint returned an invalid response.' },
          { status: 502 }
        );
      }
      const text = chunkText(parsed);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          if (text) controller.enqueue(encoder.encode(sseFrame({ type: 'delta', text })));
          controller.enqueue(encoder.encode(sseFrame({ type: 'done', text })));
          controller.close();
        },
      });
      return new Response(stream, { headers: sseHeaders() });
    }

    const upstreamReader = upstream.body?.getReader();
    if (!upstreamReader) {
      return NextResponse.json({ error: 'The AI endpoint returned an empty response.' }, { status: 502 });
    }

    let clientCancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const decoder = new TextDecoder();
        let buffer = '';
        let fullText = '';
        const safeEnqueue = (frame: string) => {
          if (clientCancelled) return;
          try {
            controller.enqueue(encoder.encode(frame));
          } catch {
            clientCancelled = true;
          }
        };

        try {
          while (!clientCancelled) {
            const { value, done } = await upstreamReader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const rawLine of lines) {
              if (clientCancelled) break;
              const line = rawLine.trim();
              if (!line) continue;
              let jsonStr = line;
              if (line.startsWith('data:')) jsonStr = line.slice(5).trim();
              if (!jsonStr || jsonStr === '[DONE]') continue;
              try {
                const parsed = JSON.parse(jsonStr) as UpstreamChunk;
                const delta = chunkText(parsed);
                if (delta) {
                  fullText += delta;
                  safeEnqueue(sseFrame({ type: 'delta', text: delta }));
                }
              } catch {
                // Skip non-JSON keepalive lines.
              }
            }
          }
          // Process a final line only if it isn't a raw SSE frame without a trailing newline.
          if (!clientCancelled) {
            safeEnqueue(sseFrame({ type: 'done', text: fullText }));
          }
        } catch (err) {
          if (!clientCancelled) {
            console.error(
              '[ai/live-note] stream interrupted:',
              err instanceof Error ? err.message : err
            );
            safeEnqueue(sseFrame({ type: 'error', error: 'Live notes stream was interrupted.' }));
          }
        } finally {
          try {
            controller.close();
          } catch {
            // controller already closed/cancelled
          }
        }
      },
      cancel() {
        clientCancelled = true;
        return upstreamReader.cancel().catch(() => undefined);
      },
    });

    return new Response(stream, { headers: sseHeaders() });
  } catch (err) {
    return apiError(err);
  }
}
