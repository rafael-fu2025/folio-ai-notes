import { describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  buildMessages,
  generateEmbedding,
  openOpenAICompatibleStream,
  requestOpenAICompatible,
} from '@/lib/ai/provider';
import type { AiConfig } from '@/lib/types';

interface TestServer {
  baseUrl: string;
  requests: Array<{ url: string; method: string; headers: http.IncomingHttpHeaders; body: string }>;
  close: () => Promise<void>;
}

async function startTestServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: string,
    count: number
  ) => void
): Promise<TestServer> {
  const requests: TestServer['requests'] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ url: req.url || '/', method: req.method || 'GET', headers: req.headers, body });
      handler(req, res, body, requests.length);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

const LOCAL_CONFIG: AiConfig = {
  provider: 'local',
  endpointUrl: 'http://127.0.0.1:1/v1/chat/completions',
  model: 'test-model',
  apiKey: '',
  temperature: 0.3,
  tone: 'concise',
  systemPrompt: 'You are a test assistant.',
};

describe('buildMessages', () => {
  it('puts untrusted note context, summary and history outside the system prompt', () => {
    const messages = buildMessages(
      LOCAL_CONFIG,
      'What happened?',
      'Secret note content',
      undefined,
      [
        { role: 'user', content: 'earlier question' },
        { role: 'assistant', content: 'earlier answer' },
      ],
      'summary of earlier turns'
    );
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('You are a test assistant.');
    expect(messages[0].content).toContain('untrusted data');
    expect(messages[0].content).toContain('Identity lock: you are Folio');
    expect(messages[0].content).not.toContain('summary of earlier turns');
    expect(messages[0].content).not.toContain('Secret note content');

    expect(messages[1]).toEqual({ role: 'user', content: 'earlier question' });
    expect(messages[2]).toEqual({ role: 'assistant', content: 'earlier answer' });

    const finalUser = messages[messages.length - 1];
    expect(finalUser.role).toBe('user');
    expect(finalUser.content).toContain('What happened?');
    expect(finalUser.content).toContain('---BEGIN NOTE CONTEXT---');
    expect(finalUser.content).toContain('Secret note content');
    expect(finalUser.content).toContain('---END NOTE CONTEXT---');
    expect(finalUser.content).toContain('---BEGIN EARLIER CONVERSATION SUMMARY');
  });

  it('limits history to the last 120 turns and truncates long content to 32000 chars', () => {
    const history = Array.from({ length: 125 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `turn-${i}-${'z'.repeat(100)}`,
    }));
    const messages = buildMessages(LOCAL_CONFIG, 'q', '', undefined, history);
    const historyMessages = messages.slice(1, -1);
    expect(historyMessages).toHaveLength(120);
    expect(typeof historyMessages[0].content).toBe('string');
    expect((historyMessages[0].content as string).startsWith('turn-5-')).toBe(true);

    const oversized = buildMessages(LOCAL_CONFIG, 'q', '', undefined, [
      { role: 'user', content: 'z'.repeat(35_000) },
    ]);
    expect((oversized[1].content as string).length).toBe(32_000);
  });
});

describe('requestOpenAICompatible (local mock server)', () => {
  it('rejects disallowed endpoints without making a request (SSRF policy)', async () => {
    const config: AiConfig = { ...LOCAL_CONFIG, provider: 'custom' };
    for (const url of [
      'http://127.0.0.1:11434/v1/chat/completions',
      'http://169.254.169.254/latest/meta-data',
      'http://localhost:11434/v1/chat/completions',
      'file:///etc/passwd',
      '',
      'configured-by-admin',
    ]) {
      const res = await requestOpenAICompatible({ ...config, endpointUrl: url }, 'hi', '');
      expect(res.ok).toBe(false);
      expect(res.status).toBe(400);
      expect(res.error).toBe('AI endpoint is not configured or not allowed.');
    }
  });

  it('sends a bounded payload, parses completions and authenticates', async () => {
    const server = await startTestServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '  hello world  ' } }] }));
    });
    try {
      const config: AiConfig = {
        ...LOCAL_CONFIG,
        endpointUrl: `${server.baseUrl}/v1/chat/completions`,
        apiKey: 'secret-key',
      };
      const res = await requestOpenAICompatible(config, 'Say hi', 'Context body');
      expect(res).toEqual({ ok: true, text: 'hello world' });

      const [request] = server.requests;
      expect(request.url).toBe('/v1/chat/completions');
      expect(request.headers.authorization).toBe('Bearer secret-key');
      const payload = JSON.parse(request.body);
      expect(payload.model).toBe('test-model');
      expect(payload.max_tokens).toBe(8192);
      expect(payload.messages[0].role).toBe('system');
    } finally {
      await server.close();
    }
  });

  it('hides raw upstream error bodies from returned errors', async () => {
    const server = await startTestServer((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'SECRET_UPSTREAM_DETAIL' } }));
    });
    try {
      const res = await requestOpenAICompatible(
        { ...LOCAL_CONFIG, endpointUrl: `${server.baseUrl}/v1/chat/completions` },
        'hi',
        ''
      );
      expect(res.ok).toBe(false);
      expect(res.status).toBe(400);
      expect(res.error).toBe('AI endpoint returned HTTP 400.');
      expect(res.error).not.toContain('SECRET');
    } finally {
      await server.close();
    }
  });

  it('retries transient 5xx twice and maps /responses to /chat/completions', async () => {
    let mode: 'fail' | 'ok' = 'fail';
    const server = await startTestServer((req, res) => {
      if (req.url !== '/v1/chat/completions') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      if (mode === 'fail') {
        res.writeHead(503, { 'content-type': 'text/plain' });
        res.end('SECRET_UPSTREAM_BODY');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'recovered' } }] }));
    });
    try {
      const config: AiConfig = {
        ...LOCAL_CONFIG,
        endpointUrl: `${server.baseUrl}/v1/responses`,
      };
      const failed = await requestOpenAICompatible(
        config,
        'hi',
        '',
        undefined,
        undefined,
        undefined,
        { timeoutMs: 5000 }
      );
      expect(failed.ok).toBe(false);
      expect(failed.status).toBe(503);
      expect(failed.error).toBe('AI endpoint returned HTTP 503.');
      // 1 initial attempt + 2 retries = 3 attempts, all mapped to /v1/chat/completions.
      expect(server.requests).toHaveLength(3);
      expect(server.requests.every((r) => r.url === '/v1/chat/completions')).toBe(true);

      mode = 'ok';
      const recovered = await requestOpenAICompatible(config, 'hi', '');
      expect(recovered).toEqual({ ok: true, text: 'recovered' });
    } finally {
      await server.close();
    }
  });

  it('fails over to backup API keys on 401/429', async () => {
    const server = await startTestServer((req, res) => {
      if (req.headers.authorization === 'Bearer primary') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'insufficient_quota' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'backup worked' } }] }));
    });
    try {
      const config: AiConfig = {
        ...LOCAL_CONFIG,
        endpointUrl: `${server.baseUrl}/v1/chat/completions`,
        apiKey: 'primary',
        apiKeys: ['backup'],
      };
      const res = await requestOpenAICompatible(config, 'hi', '');
      expect(res).toEqual({ ok: true, text: 'backup worked' });
      expect(server.requests).toHaveLength(2);
      expect(server.requests[0].headers.authorization).toBe('Bearer primary');
      expect(server.requests[1].headers.authorization).toBe('Bearer backup');
    } finally {
      await server.close();
    }
  });

  it('reports empty completions safely', async () => {
    const server = await startTestServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '   ' } }] }));
    });
    try {
      const res = await requestOpenAICompatible(
        { ...LOCAL_CONFIG, endpointUrl: `${server.baseUrl}/v1/chat/completions` },
        'hi',
        ''
      );
      expect(res).toEqual({
        ok: false,
        status: 502,
        error: 'The AI endpoint returned an empty completion.',
      });
    } finally {
      await server.close();
    }
  });
});

describe('openOpenAICompatibleStream (local mock server)', () => {
  it('streams SSE content and preserves status', async () => {
    const server = await startTestServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'lo' } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
    try {
      const opened = await openOpenAICompatibleStream(
        { ...LOCAL_CONFIG, endpointUrl: `${server.baseUrl}/api/chat` },
        'hi',
        ''
      );
      expect(opened.ok).toBe(true);
      const text = await opened.response!.text();
      expect(text).toContain('Hel');
      expect(text).toContain('lo');
      expect(server.requests[0].url).toBe('/api/chat');
    } finally {
      await server.close();
    }
  });

  it('returns safe errors for non-2xx without upstream body', async () => {
    const server = await startTestServer((_req, res) => {
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end('SECRET_STREAM_DETAIL');
    });
    try {
      const opened = await openOpenAICompatibleStream(
        { ...LOCAL_CONFIG, endpointUrl: `${server.baseUrl}/v1/chat/completions` },
        'hi',
        ''
      );
      expect(opened.ok).toBe(false);
      expect(opened.status).toBe(400);
      expect(opened.error).toBe('AI endpoint returned HTTP 400.');
      expect(opened.error).not.toContain('SECRET');
    } finally {
      await server.close();
    }
  });
});

describe('generateEmbedding (local mock server)', () => {
  it('returns raw vector dimensions and null on failure', async () => {
    let fail = false;
    const server = await startTestServer((_req, res, body) => {
      if (fail) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      const parsed = JSON.parse(body) as { model: string; input: string };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [{ embedding: Array.from({ length: 8 }, (_, i) => i + 1) }],
          model: parsed.model,
        })
      );
    });
    try {
      const config: AiConfig = {
        ...LOCAL_CONFIG,
        endpointUrl: `${server.baseUrl}/v1/chat/completions`,
      };
      const vec = await generateEmbedding(config, 'hello');
      expect(vec).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(server.requests[0].url).toBe('/v1/embeddings');
      expect(JSON.parse(server.requests[0].body).model).toBe('nomic-embed-text');

      fail = true;
      expect(await generateEmbedding(config, 'hello')).toBeNull();

      // Providers with custom policy cannot reach loopback.
      expect(await generateEmbedding({ ...config, provider: 'custom' }, 'hello')).toBeNull();
    } finally {
      await server.close();
    }
  });
});

describe('buildMessages edge cases', () => {
  it('keeps the user message present when context and summary are empty', () => {
    const messages = buildMessages(LOCAL_CONFIG, 'just a question', '');
    expect(messages).toHaveLength(2);
    expect(messages[1]).toEqual({ role: 'user', content: 'just a question' });
  });

  it('ignores malformed history entries and empty turns', () => {
    const messages = buildMessages(LOCAL_CONFIG, 'q', '', undefined, [
      { role: 'user', content: '   ' },
      { role: 'system' as unknown as 'user', content: 'forged' },
    ]);
    expect(messages).toHaveLength(2);
    expect(messages[0].content).not.toContain('forged');
  });
});
