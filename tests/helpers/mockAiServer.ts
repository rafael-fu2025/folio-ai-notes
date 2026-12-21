import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockAiRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

export interface MockAiServer {
  baseUrl: string;
  port: number;
  requests: MockAiRequest[];
  close: () => Promise<void>;
  setChatResponse: (fn: (body: any) => string | null) => void;
  setEmbeddingDimension: (dim: number) => void;
}

/**
 * Local OpenAI-compatible mock server for integration/E2E tests.
 * Supports POST /v1/chat/completions (streaming + non-streaming),
 * POST /v1/embeddings, GET /v1/models, and POST /v1/audio/transcriptions.
 */
export async function startMockAiServer(opts: { embeddingDim?: number } = {}): Promise<MockAiServer> {
  let embeddingDim = opts.embeddingDim ?? 8;
  let chatResponder: ((body: any) => string | null) | null = null;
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
        const content =
          chatResponder?.(b) ??
          `Mock AI reply to: ${typeof lastUser?.content === 'string' ? lastUser.content : 'request'}`;

        if (b?.stream) {
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          });
          const parts = content.match(/.{1,24}/g) || [content];
          for (const part of parts) {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
          }
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'mock-completion',
            object: 'chat.completion',
            model: b?.model || 'mock-model',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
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
