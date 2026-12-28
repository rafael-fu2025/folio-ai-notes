import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  candidateSerperKeys,
  fetchWebPage,
  isSerperKeyFailoverStatus,
  parseSerperResults,
  searchWeb,
  WebSearchError,
} from '@/lib/ai/webSearch';

describe('parseSerperResults', () => {
  const payload = {
    organic: [
      { title: 'First  result', link: 'https://example.com/a', snippet: 'Snippet one.', date: 'Jan 5, 2025', source: 'Example' },
      { title: 'Bad link', link: 'javascript:alert(1)', snippet: 'ignored' },
      { title: '', link: 'ftp://example.com/file', snippet: 'ignored too' },
      { title: 'Second result', link: 'http://example.org/b', snippet: 'Snippet two.' },
    ],
    answerBox: { answer: '42 is the answer', title: 'Source title', link: 'https://example.com/answer' },
    peopleAlsoAsk: [{ question: 'What is the question?' }, { question: '  ' }, { question: 'Another?' }],
  };

  it('keeps only http(s) results, cleans text, and respects the limit', () => {
    const res = parseSerperResults(payload, 'test query', 6);
    expect(res.query).toBe('test query');
    expect(res.results).toHaveLength(2);
    expect(res.results[0]).toEqual({
      title: 'First result',
      url: 'https://example.com/a',
      snippet: 'Snippet one.',
      meta: 'Example · Jan 5, 2025',
    });
    expect(res.results[1].url).toBe('http://example.org/b');
    expect(res.results[1].meta).toBeUndefined();
  });

  it('honours the limit and tolerates missing fields', () => {
    expect(parseSerperResults(payload, 'q', 1).results).toHaveLength(1);
    expect(parseSerperResults({}, 'q')).toEqual({ query: 'q', results: [] });
    expect(parseSerperResults(null, 'q')).toEqual({ query: 'q', results: [] });
  });

  it('extracts the answer box and related questions', () => {
    const res = parseSerperResults(payload, 'q');
    expect(res.answerBox).toBe('42 is the answer — Source title (https://example.com/answer)');
    expect(res.relatedQuestions).toEqual(['What is the question?', 'Another?']);
  });
});

describe('searchWeb and fetchWebPage against a local mock server', () => {
  let server: http.Server;
  let baseUrl: string;
  const seen: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        seen.push({ method: req.method || 'GET', url: req.url || '/', headers: req.headers, body });
        if (req.url === '/serper') {
          if (req.headers['x-api-key'] === 'bad-key') {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ message: 'Unauthorized' }));
            return;
          }
          if (req.headers['x-api-key'] === 'quota-key') {
            res.writeHead(403, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ message: 'Not enough credits' }));
            return;
          }
          if (req.headers['x-api-key'] === 'rate-key') {
            res.writeHead(429, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ message: 'Too many requests' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              organic: [
                { title: 'Result A', link: 'https://example.com/a', snippet: 'Alpha snippet' },
                { title: 'Result B', link: 'https://example.com/b', snippet: 'Beta snippet' },
              ],
            })
          );
          return;
        }
        if (req.url === '/page') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end('<html><head><title>Page Title</title></head><body><article><h1>Heading</h1><p>Readable body text.</p></article></body></html>');
          return;
        }
        if (req.url === '/plain') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('just plain text');
          return;
        }
        if (req.url === '/binary') {
          res.writeHead(200, { 'content-type': 'application/pdf' });
          res.end('%PDF-1.4');
          return;
        }
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('posts to Serper with the key and parses the results', async () => {
    seen.length = 0;
    const res = await searchWeb('my query', 2, {
      apiKey: 'test-key',
      endpointUrl: `${baseUrl}/serper`,
      allowLocalEndpoint: true,
    });
    expect(res.results.map((r) => r.title)).toEqual(['Result A', 'Result B']);
    const req = seen[0];
    expect(req.method).toBe('POST');
    expect(req.headers['x-api-key']).toBe('test-key');
    expect(JSON.parse(req.body)).toEqual({ q: 'my query', num: 2 });
  });

  it('reports missing keys, rejected keys and empty queries clearly', async () => {
    await expect(
      searchWeb('q', 5, { apiKey: '', endpointUrl: `${baseUrl}/serper`, allowLocalEndpoint: true })
    ).rejects.toThrow(/not configured/i);
    await expect(searchWeb('   ', 5, { apiKey: 'k', endpointUrl: `${baseUrl}/serper`, allowLocalEndpoint: true })).rejects.toThrow(
      /required/i
    );
    await expect(
      searchWeb('q', 5, { apiKey: 'bad-key', endpointUrl: `${baseUrl}/serper`, allowLocalEndpoint: true })
    ).rejects.toThrow(/rejected/i);
  });

  it('reads an HTML page as readable text', async () => {
    const page = await fetchWebPage(`${baseUrl}/page`, { allowLocal: true });
    expect(page.title).toBe('Page Title');
    expect(page.content).toContain('# Heading');
    expect(page.content).toContain('Readable body text.');
    expect(page.contentType).toBe('text/html');
    expect(page.truncated).toBe(false);
  });

  it('reads plain text pages and rejects non-text content types', async () => {
    const plain = await fetchWebPage(`${baseUrl}/plain`, { allowLocal: true });
    expect(plain.content).toBe('just plain text');
    await expect(fetchWebPage(`${baseUrl}/binary`, { allowLocal: true })).rejects.toThrow(/not a readable web page/i);
    await expect(fetchWebPage(`${baseUrl}/missing`, { allowLocal: true })).rejects.toThrow(/HTTP 404/);
  });

  it('blocks private/loopback URLs unless explicitly allowed', async () => {
    await expect(fetchWebPage(`${baseUrl}/page`)).rejects.toBeInstanceOf(WebSearchError);
    await expect(fetchWebPage('http://169.254.169.254/latest/meta-data')).rejects.toThrow(/cannot be opened/i);
  });
});

describe('Serper key rotation', () => {
  let server: http.Server;
  let baseUrl: string;
  const usedKeys: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const key = String(req.headers['x-api-key'] || '');
        usedKeys.push(key);
        if (key === 'bad-key' || key === 'quota-key') {
          res.writeHead(key === 'bad-key' ? 401 : 403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: key === 'bad-key' ? 'Unauthorized' : 'Not enough credits' }));
          return;
        }
        if (key === 'rate-key') {
          res.writeHead(429, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'Too many requests' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ organic: [{ title: 'OK', link: 'https://ok.example/1', snippet: 'ok' }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    usedKeys.length = 0;
  });

  const run = (apiKeys: string[]) =>
    searchWeb('q', 2, { apiKeys, endpointUrl: `${baseUrl}/serper`, allowLocalEndpoint: true });

  it('tries the primary first and stops when it works', async () => {
    const res = await run(['good-1', 'good-2']);
    expect(res.results[0].title).toBe('OK');
    expect(usedKeys).toEqual(['good-1']);
  });

  it('skips a rejected key and uses the next backup', async () => {
    const res = await run(['bad-key', 'good-2']);
    expect(res.results).toHaveLength(1);
    expect(usedKeys).toEqual(['bad-key', 'good-2']);
  });

  it('rotates past quota-exhausted (403) and rate-limited (429) keys', async () => {
    await run(['quota-key', 'rate-key', 'good-3']);
    expect(usedKeys).toEqual(['quota-key', 'rate-key', 'good-3']);
  });

  it('reports which key failed when every key is rejected', async () => {
    await expect(run(['bad-key', 'quota-key'])).rejects.toThrow(/key #2 was rejected.*Not enough credits/i);
    expect(usedKeys).toEqual(['bad-key', 'quota-key']);
  });

  it('does not retry other keys on a non-key error (HTTP 500)', async () => {
    const server500 = http.createServer((_req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise<void>((resolve) => server500.listen(0, '127.0.0.1', () => resolve()));
    const url = `http://127.0.0.1:${(server500.address() as AddressInfo).port}/serper`;
    try {
      await expect(searchWeb('q', 2, { apiKeys: ['good-1', 'good-2'], endpointUrl: url, allowLocalEndpoint: true })).rejects.toThrow(/HTTP 500/);
    } finally {
      await new Promise<void>((resolve) => server500.close(() => resolve()));
    }
  });

  it('dedupes candidate keys (apiKey + apiKeys) and reports the total count', async () => {
    await run(['good-1', 'good-1', '']);
    expect(usedKeys).toEqual(['good-1']);
    expect(candidateSerperKeys({ apiKey: 'a', apiKeys: ['a', 'b', 'b', ''] })).toEqual(['a', 'b']);
    expect(isSerperKeyFailoverStatus(401)).toBe(true);
    expect(isSerperKeyFailoverStatus(429)).toBe(true);
    expect(isSerperKeyFailoverStatus(500)).toBe(false);
  });
});
