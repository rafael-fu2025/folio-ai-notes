import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockAiRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

/** Object form for chat responses that includes tool calls. */
export interface MockToolCallSpec {
  id?: string;
  name: string;
  arguments: Record<string, unknown> | string;
}

export interface MockChatObjectResponse {
  content?: string;
  toolCalls?: MockToolCallSpec[];
  finishReason?: string;
}

export type MockChatResponse = string | MockChatObjectResponse | null;

export interface MockAiServer {
  baseUrl: string;
  port: number;
  requests: MockAiRequest[];
  close: () => Promise<void>;
  setChatResponse: (fn: (body: any) => MockChatResponse) => void;
  setEmbeddingDimension: (dim: number) => void;
}

function normalizeChatResponse(resp: MockChatResponse): {
  content: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  finishReason: string;
} | null {
  if (resp === null || resp === undefined) return null;
  if (typeof resp === 'string') {
    return { content: resp, toolCalls: [], finishReason: 'stop' };
  }
  const rawCalls = Array.isArray(resp.toolCalls) ? resp.toolCalls : [];
  const toolCalls = rawCalls
    .filter((tc) => tc && typeof tc.name === 'string' && tc.name.trim())
    .map((tc, idx) => {
      let args: string;
      if (typeof tc.arguments === 'string') {
        args = tc.arguments;
      } else {
        try {
          args = JSON.stringify(tc.arguments ?? {});
        } catch {
          args = '{}';
        }
      }
      return {
        id: typeof tc.id === 'string' && tc.id ? tc.id : `call_mock_${idx}`,
        name: tc.name,
        arguments: args,
      };
    });
  const content = typeof resp.content === 'string' ? resp.content : '';
  const finishReason =
    resp.finishReason || (toolCalls.length > 0 ? 'tool_calls' : 'stop');
  return { content, toolCalls, finishReason };
}

function fragmentArguments(args: string, size = 12): string[] {
  if (!args) return [''];
  const out: string[] = [];
  for (let i = 0; i < args.length; i += size) out.push(args.slice(i, i + size));
  return out;
}

/**
 * Local OpenAI-compatible mock server for integration/E2E tests.
 * Supports POST /v1/chat/completions (streaming + non-streaming, with optional
 * streamed tool calls), POST /v1/embeddings, GET /v1/models, and
 * POST /v1/audio/transcriptions.
 */
export async function startMockAiServer(opts: { embeddingDim?: number } = {}): Promise<MockAiServer> {
  let embeddingDim = opts.embeddingDim ?? 8;
  let chatResponder: ((body: any) => MockChatResponse) | null = null;
  const requests: MockAiRequest[] = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown = null;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      const url = req.url || '/';
      requests.push({ method: req.method || 'GET', url, headers: req.headers, body });

      if (req.method === 'GET' && url.startsWith('/v1/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model' }, { id: 'mock-model-2' }] }));
        return;
      }

      if (req.method === 'POST' && url.startsWith('/v1/embeddings')) {
        const input = String((body as any)?.input ?? '');
        const embedding = Array.from({ length: embeddingDim }, (_, i) => {
          // Deterministic, normalized-ish vector based on input
          const seed = input.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
          return Math.sin(seed + i * 1.7) / Math.sqrt(embeddingDim);
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ object: 'embedding', index: 0, embedding }], model: 'mock-embed' }));
        return;
      }

      if (req.method === 'POST' && url.startsWith('/v1/audio/transcriptions')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ text: 'Mock transcription of uploaded audio.', segments: [{ start: 0, end: 1.5, text: 'Mock transcription.' }] }));
        return;
      }

      if (req.method === 'POST' && url.startsWith('/v1/chat/completions')) {
        const b = body as any;
        const lastUser = Array.isArray(b?.messages)
          ? [...b.messages].reverse().find((m: any) => m.role === 'user')
          : null;
        const fallback: MockChatObjectResponse = {
          content: `Mock AI reply to: ${typeof lastUser?.content === 'string' ? lastUser.content : 'request'}`,
        };
        const normalized = normalizeChatResponse(chatResponder?.(b) ?? fallback) ?? {
          content: '',
          toolCalls: [],
          finishReason: 'stop',
        };
        const hasTools = Array.isArray(b?.tools) && b.tools.length > 0;

        if (b?.stream) {
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          });
          const writeChunk = (payload: unknown) => {
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
          };
          const content = normalized.content;
          if (content) {
            const parts = content.match(/.{1,24}/g) || [content];
            for (const part of parts) {
              writeChunk({ choices: [{ delta: { content: part } }] });
            }
          }
          if (hasTools && normalized.toolCalls.length > 0) {
            normalized.toolCalls.forEach((tc, index) => {
              writeChunk({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index,
                          id: tc.id,
                          type: 'function',
                          function: { name: tc.name, arguments: '' },
                        },
                      ],
                    },
                  },
                ],
              });
              for (const frag of fragmentArguments(tc.arguments)) {
                writeChunk({
                  choices: [
                    {
                      delta: {
                        tool_calls: [{ index, function: { arguments: frag } }],
                      },
                    },
                  ],
                });
              }
            });
            writeChunk({
              choices: [{ delta: {}, finish_reason: normalized.finishReason || 'tool_calls' }],
            });
          }
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        const message: Record<string, unknown> = {
          role: 'assistant',
          content: normalized.content || null,
        };
        if (hasTools && normalized.toolCalls.length > 0) {
          message.tool_calls = normalized.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: tc.arguments },
          }));
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'mock-completion',
            object: 'chat.completion',
            model: b?.model || 'mock-model',
            choices: [
              {
                index: 0,
                message,
                finish_reason: hasTools && normalized.toolCalls.length > 0
                  ? normalized.finishReason || 'tool_calls'
                  : normalized.finishReason || 'stop',
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Not found' } }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const port = address.port;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
    setChatResponse: (fn) => {
      chatResponder = fn;
    },
    setEmbeddingDimension: (dim) => {
      embeddingDim = dim;
    },
  };
}
