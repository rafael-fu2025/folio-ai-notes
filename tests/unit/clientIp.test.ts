import { describe, expect, it } from 'vitest';
import {
  extractClientIpFromForwardedFor,
  getClientIp,
  normalizeIpToken,
  parseTrustedProxyHops,
} from '@/lib/clientIp';

describe('parseTrustedProxyHops', () => {
  it('defaults to 1 when unset or blank', () => {
    expect(parseTrustedProxyHops(undefined)).toBe(1);
    expect(parseTrustedProxyHops('')).toBe(1);
    expect(parseTrustedProxyHops('   ')).toBe(1);
  });

  it('parses booleans and numbers', () => {
    expect(parseTrustedProxyHops('false')).toBe(0);
    expect(parseTrustedProxyHops('off')).toBe(0);
    expect(parseTrustedProxyHops('true')).toBe(1);
    expect(parseTrustedProxyHops('2')).toBe(2);
    expect(parseTrustedProxyHops('0')).toBe(0);
  });

  it('clamps invalid or extreme values safely', () => {
    expect(parseTrustedProxyHops('-3')).toBe(1);
    expect(parseTrustedProxyHops('abc')).toBe(1);
    expect(parseTrustedProxyHops('999')).toBe(16);
  });
});

describe('normalizeIpToken', () => {
  it('normalizes IPv4, IPv6, brackets and mapped addresses', () => {
    expect(normalizeIpToken(' 203.0.113.7 ')).toBe('203.0.113.7');
    expect(normalizeIpToken('203.0.113.7:443')).toBe('203.0.113.7');
    expect(normalizeIpToken('[2001:db8::1]')).toBe('2001:db8::1');
    expect(normalizeIpToken('2001:DB8::1')).toBe('2001:db8::1');
    expect(normalizeIpToken('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it('rejects non-IP tokens', () => {
    expect(normalizeIpToken('unknown')).toBeNull();
    expect(normalizeIpToken('')).toBeNull();
    expect(normalizeIpToken(null)).toBeNull();
  });
});

describe('extractClientIpFromForwardedFor', () => {
  it('takes the right-most entry (nearest trusted proxy) for one hop', () => {
    // Client-supplied left-most value must be ignored.
    expect(
      extractClientIpFromForwardedFor('6.6.6.6, 203.0.113.9', { trustedProxyHops: 1 })
    ).toBe('203.0.113.9');
  });

  it('walks further left when multiple proxies are trusted', () => {
    expect(
      extractClientIpFromForwardedFor('6.6.6.6, 198.51.100.2, 203.0.113.9', {
        trustedProxyHops: 2,
      })
    ).toBe('198.51.100.2');
  });

  it('ignores non-IP junk and clamps when the chain is shorter than the hop count', () => {
    expect(
      extractClientIpFromForwardedFor('unknown, 203.0.113.9, garbage', { trustedProxyHops: 1 })
    ).toBe('203.0.113.9');
    expect(extractClientIpFromForwardedFor('203.0.113.9', { trustedProxyHops: 5 })).toBe(
      '203.0.113.9'
    );
  });

  it('returns null when proxy headers are not trusted or the header is empty', () => {
    expect(extractClientIpFromForwardedFor('203.0.113.9', { trustedProxyHops: 0 })).toBeNull();
    expect(extractClientIpFromForwardedFor('', { trustedProxyHops: 1 })).toBeNull();
    expect(extractClientIpFromForwardedFor(null, { trustedProxyHops: 1 })).toBeNull();
  });
});

describe('getClientIp', () => {
  const makeReq = (headers: Record<string, string>) =>
    new Request('http://localhost/api/test', { headers });

  it('uses the right-most X-Forwarded-For value by default', () => {
    const req = makeReq({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9' });
    expect(getClientIp(req)).toBe('203.0.113.9');
  });

  it('falls back to X-Real-IP when no forwarded-for is present', () => {
    const req = makeReq({ 'x-real-ip': '198.51.100.7' });
    expect(getClientIp(req)).toBe('198.51.100.7');
  });

  it('returns unknown when proxy headers are disabled', () => {
    const req = makeReq({ 'x-forwarded-for': '203.0.113.9', 'x-real-ip': '198.51.100.7' });
    expect(getClientIp(req, { trustedProxyHops: 0 })).toBe('unknown');
  });

  it('returns unknown when no usable IP header exists', () => {
    expect(getClientIp(makeReq({}))).toBe('unknown');
  });
});
