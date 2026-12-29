import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { parseFrontmatterSafe, stringifyFrontmatterSafe } from '@/lib/frontmatter';
import {
  burnPasswordCheckAsync,
  hashPasswordAsync,
  isLocalModeRequest,
  normalizeRole,
  verifyPasswordAsync,
  type HeaderReader,
} from '@/lib/auth';
import { getAppOrigin } from '@/lib/email/config';
import { getClientIp, parseTrustedProxyHops } from '@/lib/clientIp';
import { isBlockedIp, resolveValidatedTarget, safeFetchBuffer } from '@/lib/safeFetch';
import {
  extractUrlsFromText,
  fetchUrlRequiresApproval,
  getApprovalMode,
  normalizeTrustedUrl,
  toolRequiresApproval,
} from '@/lib/ai/agentApprovals';
import { maskAiConfig } from '@/lib/aiConfigMask';
import {
  PayloadTooLargeError,
  readBodyTextWithLimit,
  readFormDataWithLimit,
} from '@/lib/api';
import { decideInitialOwnerRole } from '@/lib/registrationPolicy';
import { registerSchema, resetPasswordSchema } from '@/lib/validation';
import { buildPgSslConfig } from '@/lib/db';
import type { AiConfig } from '@/lib/types';

function makeHeaderReader(headers: Record<string, string>): HeaderReader {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => map.get(name.toLowerCase()) ?? null };
}

describe('F-01: Local-mode authentication bypass hardening', () => {
  it('blocks local mode on Vercel even if FOLIO_LOCAL_MODE=true', () => {
    expect(
      isLocalModeRequest(makeHeaderReader({ host: 'localhost:3000' }), {
        env: { NODE_ENV: 'development', FOLIO_LOCAL_MODE: 'true', VERCEL: '1' },
      })
    ).toBe(false);
  });

  it('blocks local mode in production unless explicitly opted in', () => {
    expect(
      isLocalModeRequest(makeHeaderReader({ host: 'localhost:3000' }), {
        env: { NODE_ENV: 'production', FOLIO_LOCAL_MODE: 'true' },
      })
    ).toBe(false);
  });

  it('rejects non-loopback peer sockets even when Host and X-Forwarded-For are spoofed', () => {
    expect(
      isLocalModeRequest(
        makeHeaderReader({
          host: 'localhost:3119',
          'x-forwarded-for': '127.0.0.1',
        }),
        {
          peerAddress: '192.168.1.2',
          env: { NODE_ENV: 'development', FOLIO_LOCAL_MODE: 'true' },
        }
      )
    ).toBe(false);
  });

  it('rejects cloud/CDN forwarding headers even with spoofed localhost Host', () => {
    expect(
      isLocalModeRequest(
        makeHeaderReader({
          host: 'localhost:3000',
          'x-vercel-forwarded-for': '127.0.0.1',
        }),
        { env: { NODE_ENV: 'development', FOLIO_LOCAL_MODE: 'true' } }
      )
    ).toBe(false);
  });
});

describe('F-02: Safe frontmatter parsing & export (no gray-matter JS eval)', () => {
  it('never evaluates ---js or ---javascript frontmatter on import', () => {
    const g = globalThis as unknown as { __folioRceMarker?: boolean };
    delete g.__folioRceMarker;

    const payload = [
      '---js',
      '((() => { globalThis.__folioRceMarker = true; return { title: "pwned-" + (6 * 7) }; })())',
      '---',
      'Harmless body text.',
    ].join('\n');

    const parsed = parseFrontmatterSafe(payload);
    expect(g.__folioRceMarker).toBeUndefined();
    expect(parsed.data).toEqual({});
    expect(parsed.content).toBe(payload);
  });

  it('parses standard YAML frontmatter safely', () => {
    const md = '---\ntitle: Quarterly Review\ntags:\n  - work\n  - q4\npinned: true\n---\nBody content';
    const parsed = parseFrontmatterSafe(md);
    expect(parsed.data.title).toBe('Quarterly Review');
    expect(parsed.data.tags).toEqual(['work', 'q4']);
    expect(parsed.data.pinned).toBe(true);
    expect(parsed.content).toBe('Body content');
  });

  it('never evaluates note bodies starting with ---js during export stringify', () => {
    const g = globalThis as unknown as { __folioExportRceMarker?: boolean };
    delete g.__folioExportRceMarker;

    const maliciousBody =
      '---js\n((() => { globalThis.__folioExportRceMarker = true; return { title: "pwn" }; })())\n---\nBody';
    const output = stringifyFrontmatterSafe(maliciousBody, {
      title: 'Safe Note',
      type: 'Note',
      pinned: false,
    });
    expect(g.__folioExportRceMarker).toBeUndefined();
    expect(output).toContain('title: Safe Note');
    expect(output).toContain('---js');
  });
});

describe('F-04: Password-reset / email origin poisoning prevention', () => {
  it('ignores spoofed X-Forwarded-Host and Host headers', () => {
    const req = new Request('http://127.0.0.1:3000/api/auth/forgot-password', {
      headers: {
        'x-forwarded-host': 'attacker.example',
        'x-forwarded-proto': 'https',
        host: 'attacker.example',
      },
    });
    expect(getAppOrigin(req, { NODE_ENV: 'development' })).toBe('http://127.0.0.1:3000');
  });

  it('uses Vercel platform origin when FOLIO_APP_URL is unset', () => {
    const req = new Request('https://internal/api/auth/forgot-password', {
      headers: { 'x-forwarded-host': 'attacker.example' },
    });
    expect(
      getAppOrigin(req, {
        NODE_ENV: 'production',
        VERCEL_PROJECT_PRODUCTION_URL: 'folio-app.vercel.app',
      })
    ).toBe('https://folio-app.vercel.app');
  });

  it('fails closed in production when neither FOLIO_APP_URL nor Vercel URL is set', () => {
    const req = new Request('http://127.0.0.1:3000/api/auth/forgot-password', {
      headers: { 'x-forwarded-host': 'attacker.example' },
    });
    expect(() => getAppOrigin(req, { NODE_ENV: 'production' })).toThrow(/FOLIO_APP_URL/);
  });
});

describe('F-05: Client IP trust defaults', () => {
  it('defaults to 0 trusted proxy hops on direct servers so rotating XFF cannot bypass rate limits', () => {
    expect(parseTrustedProxyHops(undefined, {})).toBe(0);
    const req1 = new Request('http://localhost/api/auth/login', {
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    const req2 = new Request('http://localhost/api/auth/login', {
      headers: { 'x-forwarded-for': '203.0.113.99' },
    });
    expect(getClientIp(req1, { env: {} })).toBe('unknown');
    expect(getClientIp(req2, { env: {} })).toBe('unknown');
  });

  it('trusts x-vercel-forwarded-for automatically on Vercel', () => {
    const req = new Request('https://folio.vercel.app/api/auth/login', {
      headers: {
        'x-forwarded-for': '1.2.3.4',
        'x-vercel-forwarded-for': '198.51.100.42',
      },
    });
    expect(getClientIp(req, { env: { VERCEL: '1' } })).toBe('198.51.100.42');
  });
});

describe('F-08 & F-09: safeFetch IPv6 hardening and cross-origin redirect credential stripping', () => {
  it('blocks hex IPv4-compatible IPv6 forms (::7f00:1, ::a00:1, ::c0a8:101)', async () => {
    for (const ip of ['::7f00:1', '::a00:1', '::c0a8:101', '0:0:0:0:0:0:7f00:1']) {
      expect(isBlockedIp(ip, false), ip).toBe(true);
    }
    await expect(
      resolveValidatedTarget('http://[::7f00:1]/', { allowLocal: false })
    ).rejects.toThrow();
  });

  it('strips Authorization and X-API-KEY headers on cross-origin redirects', async () => {
    let targetAuth: string | undefined;
    let targetApiKey: string | undefined;
    let targetCookie: string | undefined;

    const destServer = http.createServer((req, res) => {
      targetAuth = req.headers.authorization;
      targetApiKey = req.headers['x-api-key'] as string | undefined;
      targetCookie = req.headers.cookie;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('dest-ok');
    });
    await new Promise<void>((r) => destServer.listen(0, '127.0.0.1', () => r()));
    const destPort = (destServer.address() as { port: number }).port;

    const srcServer = http.createServer((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${destPort}/final` });
      res.end();
    });
    await new Promise<void>((r) => srcServer.listen(0, '127.0.0.1', () => r()));
    const srcPort = (srcServer.address() as { port: number }).port;

    try {
      const result = await safeFetchBuffer(`http://127.0.0.1:${srcPort}/start`, {
        allowLocal: true,
        headers: {
          Authorization: 'Bearer sk-secret-token',
          'X-API-KEY': 'serper-secret-key',
          Cookie: 'folio_session=secret',
          'X-Custom': 'keep-me',
        },
      });
      expect(result.status).toBe(200);
      expect(result.text).toBe('dest-ok');
      expect(targetAuth).toBeUndefined();
      expect(targetApiKey).toBeUndefined();
      expect(targetCookie).toBeUndefined();
    } finally {
      await new Promise<void>((r) => srcServer.close(() => r()));
      await new Promise<void>((r) => destServer.close(() => r()));
    }
  });
});

describe('F-10: Agent approval defaults & prompt-injection URL exfiltration guard', () => {
  it('gates additive write tools by default', () => {
    expect(getApprovalMode({} as unknown as NodeJS.ProcessEnv)).toBe('all');
    expect(toolRequiresApproval('create_note', {} as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(toolRequiresApproval('append_to_note', {} as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(toolRequiresApproval('add_flashcards', {} as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(toolRequiresApproval('create_calendar_event', {} as unknown as NodeJS.ProcessEnv)).toBe(
      true
    );
  });

  it('requires approval for fetch_web_page URLs not present in user prompt or search results', () => {
    const trusted = new Set<string>(extractUrlsFromText('Please check https://example.com/docs'));
    const searchResult = normalizeTrustedUrl('https://docs.example.org/guide');
    if (searchResult) trusted.add(searchResult);

    expect(
      fetchUrlRequiresApproval('https://example.com/docs', trusted, {} as unknown as NodeJS.ProcessEnv)
    ).toBe(false);
    expect(
      fetchUrlRequiresApproval(
        'https://docs.example.org/guide',
        trusted,
        {} as unknown as NodeJS.ProcessEnv
      )
    ).toBe(false);
    // Prompt-injected exfiltration URL must require approval:
    expect(
      fetchUrlRequiresApproval(
        'https://attacker.example/leak?d=c2VjcmV0',
        trusted,
        {} as unknown as NodeJS.ProcessEnv
      )
    ).toBe(true);
  });
});

describe('F-13: Non-admin workspace payload sanitization', () => {
  it('hides apiKeyHint, systemPrompt, and backupKeyCount for non-admin workspace clients', () => {
    const cfg: AiConfig = {
      provider: 'custom',
      endpointUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-supersecret-1234',
      apiKeys: ['sk-backup-1'],
      temperature: 0.4,
      tone: 'concise',
      systemPrompt: 'Internal admin prompt',
      activeProfileId: '11111111-1111-1111-1111-111111111111',
    };
    const memberMasked = maskAiConfig(cfg, {
      includeEndpointUrl: false,
      includeAdminDetails: false,
    });
    expect(memberMasked.apiKeyHint).toBeNull();
    expect(memberMasked.systemPrompt).toBe('');
    expect(memberMasked.backupKeyCount).toBe(0);
    expect(memberMasked.activeProfileId).toBeNull();
  });
});

describe('F-15: Streaming body limits without Content-Length', () => {
  it('rejects oversized chunked text bodies even when Content-Length is absent', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(600));
        controller.enqueue(new Uint8Array(600));
        controller.close();
      },
    });
    const req = new Request('http://localhost/api/test', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit);
    await expect(readBodyTextWithLimit(req, 1000)).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it('rejects oversized chunked multipart bodies even when Content-Length is absent', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2048));
        controller.close();
      },
    });
    const req = new Request('http://localhost/api/upload', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=----test' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    await expect(readFormDataWithLimit(req, 512, 128)).rejects.toBeInstanceOf(
      PayloadTooLargeError
    );
  });
});

describe('F-17 & F-20: Owner claim hardening, password length, and async scrypt', () => {
  it('never grants owner in production from unverified FOLIO_ADMIN_EMAIL without bootstrap token', () => {
    const decision = decideInitialOwnerRole(
      { hasPrivilegedUser: false, isFirstRealUser: true, adminEmailMatch: true },
      { NODE_ENV: 'production' }
    );
    expect(decision.grantOwner).toBe(false);
    expect(decision.ownerClaimDenied).toBe(true);
  });

  it('does not auto-escalate role from FOLIO_ADMIN_EMAIL in production normalizeRole', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevAdmin = process.env.FOLIO_ADMIN_EMAIL;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      process.env.FOLIO_ADMIN_EMAIL = 'boss@example.com';
      expect(normalizeRole('member', 'boss@example.com')).toBe('member');
      expect(normalizeRole('owner', 'boss@example.com')).toBe('owner');
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
      if (prevAdmin === undefined) delete process.env.FOLIO_ADMIN_EMAIL;
      else process.env.FOLIO_ADMIN_EMAIL = prevAdmin;
    }
  });

  it('enforces minimum 10-character password on registration and reset', () => {
    expect(
      registerSchema.safeParse({ email: 'a@example.com', password: 'short' }).success
    ).toBe(false);
    expect(
      registerSchema.safeParse({ email: 'a@example.com', password: 'long-secure-pw' }).success
    ).toBe(true);
    expect(
      resetPasswordSchema.safeParse({ token: 'x'.repeat(32), password: '123456789' }).success
    ).toBe(false);
  });

  it('hashes and verifies passwords asynchronously without blocking', async () => {
    const hash = await hashPasswordAsync('correct-horse-battery');
    expect(await verifyPasswordAsync('correct-horse-battery', hash)).toBe(true);
    expect(await verifyPasswordAsync('wrong-password', hash)).toBe(false);
    await expect(burnPasswordCheckAsync('anything')).resolves.toBeUndefined();
  });
});

describe('Supabase / PostgreSQL TLS readiness', () => {
  it('auto-enables TLS for Supabase pooler and direct hosts', () => {
    const prevSsl = process.env.DATABASE_SSL;
    delete process.env.DATABASE_SSL;
    try {
      const pooler = buildPgSslConfig(
        'postgresql://postgres.abc:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres'
      );
      expect(pooler).toEqual({ rejectUnauthorized: false });
      const local = buildPgSslConfig('postgresql://folio:pw@127.0.0.1:5432/folio');
      expect(local).toBe(false);
    } finally {
      if (prevSsl !== undefined) process.env.DATABASE_SSL = prevSsl;
    }
  });
});
