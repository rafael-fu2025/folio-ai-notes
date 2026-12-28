import http from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  isBlockedIp,
  resolveValidatedTarget,
  safeFetchBuffer,
  validateOutboundUrl,
  validateAiEndpoint,
} from '@/lib/safeFetch';

describe('isBlockedIp', () => {
  it('blocks private, loopback, link-local, metadata and reserved IPv4 by default', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '0.0.0.0',
      '100.64.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '192.0.2.1',
      '198.51.100.1',
      '203.0.113.1',
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
  });

  it('allows public IPv4 addresses', () => {
    expect(isBlockedIp('8.8.8.8')).toBe(false);
    expect(isBlockedIp('93.184.216.34')).toBe(false);
    expect(isBlockedIp('172.15.0.1')).toBe(false);
    expect(isBlockedIp('172.32.0.1')).toBe(false);
  });

  it('allows loopback/private when allowLocal is set, but never metadata/link-local', () => {
    expect(isBlockedIp('127.0.0.1', true)).toBe(false);
    expect(isBlockedIp('10.0.0.5', true)).toBe(false);
    expect(isBlockedIp('192.168.1.1', true)).toBe(false);
    expect(isBlockedIp('169.254.169.254', true)).toBe(true);
    expect(isBlockedIp('169.254.1.1', true)).toBe(true);
    expect(isBlockedIp('224.0.0.1', true)).toBe(true);
  });

  it('blocks IPv6 unsafe ranges and handles mapped IPv4', () => {
    expect(isBlockedIp('::1')).toBe(true);
    expect(isBlockedIp('::1', true)).toBe(false);
    expect(isBlockedIp('fe80::1', true)).toBe(true);
    expect(isBlockedIp('fc00::1')).toBe(true);
    expect(isBlockedIp('fc00::1', true)).toBe(false);
    expect(isBlockedIp('fd00:ec2::254', true)).toBe(true);
    expect(isBlockedIp('ff02::1')).toBe(true);
    expect(isBlockedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIp('::ffff:8.8.8.8')).toBe(false);
    expect(isBlockedIp('::ffff:7f00:1')).toBe(true);
    expect(isBlockedIp('2001:db8::1')).toBe(true);
    expect(isBlockedIp('not-an-ip')).toBe(true);
  });
});

describe('validateOutboundUrl', () => {
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const privateLookup = async () => [{ address: '10.0.0.5', family: 4 }];

  it('rejects non-http protocols and credentials', async () => {
    await expect(validateOutboundUrl('file:///etc/passwd')).rejects.toThrow();
    await expect(validateOutboundUrl('ftp://example.com/x')).rejects.toThrow();
    await expect(validateOutboundUrl('https://user:pass@example.com/x')).rejects.toThrow();
  });

  it('rejects metadata hostnames', async () => {
    await expect(validateOutboundUrl('http://metadata.google.internal/computeMetadata/v1/')).rejects.toThrow();
  });

  it('rejects hostnames resolving to private addresses unless allowLocal', async () => {
    await expect(validateOutboundUrl('https://internal.example', { lookup: privateLookup })).rejects.toThrow();
    await expect(
      validateOutboundUrl('http://ollama.local:11434', { lookup: privateLookup, allowLocal: true })
    ).resolves.toBeInstanceOf(URL);
  });

  it('accepts public hostnames', async () => {
    const url = await validateOutboundUrl('https://example.com/a', { lookup: publicLookup });
    expect(url.toString()).toBe('https://example.com/a');
  });

  it('rejects if any resolved address is blocked', async () => {
    const mixedLookup = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ];
    await expect(validateOutboundUrl('https://example.com', { lookup: mixedLookup })).rejects.toThrow();
  });
});

describe('validateAiEndpoint', () => {
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const privateLookup = async () => [{ address: '192.168.1.20', family: 4 }];

  it('rejects empty or placeholder endpoints', async () => {
    await expect(validateAiEndpoint('', 'local')).rejects.toThrow();
    await expect(validateAiEndpoint('configured-by-admin', 'local')).rejects.toThrow();
  });

  it('blocks private endpoints for custom providers', async () => {
    await expect(validateAiEndpoint('https://api.internal/v1', 'custom', privateLookup)).rejects.toThrow();
  });

  it('allows private/loopback endpoints for local providers', async () => {
    await expect(validateAiEndpoint('http://localhost:11434/v1/chat/completions', 'local')).resolves.toBeInstanceOf(URL);
    await expect(validateAiEndpoint('http://192.168.1.20:1234/v1', 'local', privateLookup)).resolves.toBeInstanceOf(URL);
  });

  it('still blocks metadata addresses even for local providers', async () => {
    await expect(validateAiEndpoint('http://169.254.169.254/latest', 'local')).rejects.toThrow();
  });

  it('allows public endpoints for custom providers', async () => {
    await expect(validateAiEndpoint('https://api.openai.com/v1', 'custom', publicLookup)).resolves.toBeInstanceOf(URL);
  });
});

describe('resolveValidatedTarget (DNS pinning)', () => {
  it('returns the validated addresses so the connection can be pinned', async () => {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const target = await resolveValidatedTarget('https://example.com/path', { lookup });
    expect(target.hostname).toBe('example.com');
    expect(target.addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
    expect(target.url.toString()).toBe('https://example.com/path');
  });

  it('rejects before returning any target when an address is blocked', async () => {
    const lookup = async () => [{ address: '127.0.0.1', family: 4 }];
    await expect(resolveValidatedTarget('https://rebind.example', { lookup })).rejects.toThrow();
  });
});

describe('safeFetchBuffer (pinned connections)', () => {
  it('connects to the pinned address even if DNS would later return a different one', async () => {
    // A real local server stands in for the validated "public" destination.
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('pinned-ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    // First lookup (validation) returns loopback; allowLocal permits it.
    let lookups = 0;
    const lookup = async () => {
      lookups += 1;
      // A rebinding attacker would return a public IP on validation and a
      // private one later; the pinned connector must never re-resolve.
      return [{ address: '127.0.0.1', family: 4 }];
    };
    try {
      const result = await safeFetchBuffer(`http://rebind.example:${port}/`, {
        allowLocal: true,
        lookup,
        timeoutMs: 5000,
      });
      expect(result.status).toBe(200);
      expect(result.text).toBe('pinned-ok');
      // Only the validation lookup ran; the socket used the pinned address.
      expect(lookups).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('revalidates and re-pins each redirect hop', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { location: '/next' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('hop-ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const seenHosts: string[] = [];
    const lookup = async (hostname: string) => {
      seenHosts.push(hostname);
      return [{ address: '127.0.0.1', family: 4 }];
    };
    try {
      const result = await safeFetchBuffer(`http://first.example:${port}/start`, {
        allowLocal: true,
        lookup,
        timeoutMs: 5000,
      });
      expect(result.status).toBe(200);
      expect(result.text).toBe('hop-ok');
      // Both the initial host and the redirect target host were validated.
      expect(seenHosts).toEqual(['first.example', 'first.example']);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
