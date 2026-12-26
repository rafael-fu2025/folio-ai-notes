import { describe, expect, it } from 'vitest';
import { apiError, readJson, assertSameOrigin, parseUuidParam, parseIntParam, TooManyRequestsError, PayloadTooLargeError } from '@/lib/api';
import { notePatchSchema } from '@/lib/validation';

function makeRequest(body: string, headers: Record<string, string> = {}, method = 'POST') {
  return new Request('http://localhost:3000/api/test', {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

describe('api helpers', () => {
  it('readJson parses valid bodies and validates schema', async () => {
    const parsed = await readJson(makeRequest(JSON.stringify({ title: 'Hi' })), notePatchSchema);
    expect(parsed.title).toBe('Hi');
  });

  it('readJson rejects invalid JSON and schema violations with 400', async () => {
    await expect(readJson(makeRequest('{nope'), notePatchSchema)).rejects.toMatchObject({ status: 400 });
    await expect(readJson(makeRequest(JSON.stringify({ type: 'Bad' })), notePatchSchema)).rejects.toMatchObject({ status: 400 });
  });

  it('readJson enforces max bytes', async () => {
    const req = makeRequest(JSON.stringify({ title: 'x'.repeat(100) }), { 'content-length': '1000' });
    await expect(readJson(req, notePatchSchema, 50)).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it('apiError hides internal errors and exposes HttpErrors', () => {
    const internal = apiError(new Error('secret db detail'));
    expect(internal.status).toBe(500);
    const body = internal.json();
    return body.then((data) => {
      expect(data.error).toBe('Internal server error.');
    });
  });

  it('apiError maps TooManyRequestsError to 429 with Retry-After', async () => {
    const res = apiError(new TooManyRequestsError('slow down', 5));
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('5');
  });

  it('parseUuidParam and parseIntParam validate', () => {
    expect(parseUuidParam('00000000-0000-0000-0000-000000000001')).toBe('00000000-0000-0000-0000-000000000001');
    expect(() => parseUuidParam('nope')).toThrow();
    expect(parseIntParam('5', { min: 1, max: 10 })).toBe(5);
    expect(() => parseIntParam('abc', { min: 1, max: 10 })).toThrow();
    expect(() => parseIntParam('50', { min: 1, max: 10 })).toThrow();
  });

  it('assertSameOrigin rejects cross-site/cross-origin mutating requests', () => {
    const good = new Request('http://localhost:3000/api/test', {
      method: 'POST',
      headers: { origin: 'http://localhost:3000', host: 'localhost:3000' },
    });
    expect(() => assertSameOrigin(good)).not.toThrow();

    const bad = new Request('http://localhost:3000/api/test', {
      method: 'POST',
      headers: { origin: 'https://evil.example', host: 'localhost:3000' },
    });
    expect(() => assertSameOrigin(bad)).toThrow();

    const secFetch = new Request('http://localhost:3000/api/test', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'cross-site', host: 'localhost:3000' },
    });
    expect(() => assertSameOrigin(secFetch)).toThrow();

    const get = new Request('http://localhost:3000/api/test', { method: 'GET' });
    expect(() => assertSameOrigin(get)).not.toThrow();
  });

  it('assertSameOrigin allows exact hosts configured in ALLOWED_DEV_ORIGINS', () => {
    const prev = process.env.ALLOWED_DEV_ORIGINS;
    process.env.ALLOWED_DEV_ORIGINS = 'qsbmns33-3000.asse.devtunnels.ms, 192.168.*.*';
    try {
      const tunnelReq = new Request('http://localhost:3000/api/test', {
        method: 'POST',
        headers: {
          origin: 'https://qsbmns33-3000.asse.devtunnels.ms',
          host: 'localhost:3000',
          'sec-fetch-site': 'same-origin',
        },
      });
      expect(() => assertSameOrigin(tunnelReq)).not.toThrow();

      // Dev tunnels may rewrite Origin to the local backend Host while setting X-Forwarded-Host
      const rewrittenTunnelReq = new Request('http://localhost:3000/api/test', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
          'x-forwarded-host': 'qsbmns33-3000.asse.devtunnels.ms',
          'sec-fetch-site': 'same-origin',
        },
      });
      expect(() => assertSameOrigin(rewrittenTunnelReq)).not.toThrow();

      // Wildcard entries do not bypass API same-origin check
      const wildcardReq = new Request('http://localhost:3000/api/test', {
        method: 'POST',
        headers: {
          origin: 'http://192.168.1.50:3000',
          host: 'localhost:3000',
        },
      });
      expect(() => assertSameOrigin(wildcardReq)).toThrow();
    } finally {
      if (prev === undefined) delete process.env.ALLOWED_DEV_ORIGINS;
      else process.env.ALLOWED_DEV_ORIGINS = prev;
    }
  });
});
