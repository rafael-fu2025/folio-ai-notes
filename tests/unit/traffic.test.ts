import { describe, expect, it } from 'vitest';
import {
  computeVisitorHash,
  extractReferrerHost,
  maskIpAddress,
  parseGeoFromHeaders,
  parseTrafficRange,
  parseUserAgent,
  sanitizeVisitPath,
} from '@/lib/traffic';
import { adminSectionFromPathname, pathnameForAdminSection } from '@/lib/workspaceRoutes';

describe('Visitor traffic helpers', () => {
  it('parses URL-encoded Vercel geo headers and Cloudflare country fallback', () => {
    const h = new Headers({
      'x-vercel-ip-country': 'ph',
      'x-vercel-ip-country-region': '07',
      'x-vercel-ip-city': 'Dumaguete%20City',
    });
    expect(parseGeoFromHeaders(h)).toEqual({
      country: 'PH',
      region: '07',
      city: 'Dumaguete City',
    });

    const cf = new Headers({ 'cf-ipcountry': 'US' });
    expect(parseGeoFromHeaders(cf)).toEqual({ country: 'US', region: '', city: '' });

    const tor = new Headers({ 'cf-ipcountry': 'T1' });
    expect(parseGeoFromHeaders(tor).country).toBe('');
  });

  it('classifies browsers, OS, device types, and bots', () => {
    expect(
      parseUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      )
    ).toEqual({
      browser: 'Chrome',
      os: 'Windows',
      deviceType: 'desktop',
      isBot: false,
    });

    expect(
      parseUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
      )
    ).toEqual({
      browser: 'Safari',
      os: 'iOS',
      deviceType: 'mobile',
      isBot: false,
    });

    expect(parseUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').isBot).toBe(
      true
    );
    expect(parseUserAgent('curl/8.4.0').isBot).toBe(true);
    expect(parseUserAgent('').isBot).toBe(true);
  });

  it('sanitizes paths and redacts private share tokens', () => {
    expect(sanitizeVisitPath('/study/audio?foo=bar#baz')).toBe('/study/audio');
    expect(sanitizeVisitPath('/share/secret-token-12345')).toBe('/share/[token]');
    expect(sanitizeVisitPath('/notebook/My%20Private%20Folder')).toBe('/notebook/[name]');
    expect(sanitizeVisitPath('https://folio-ai-notes.vercel.app/reset-password?token=abc')).toBe(
      '/reset-password'
    );
  });

  it('extracts only external referrer hostnames', () => {
    expect(
      extractReferrerHost('https://github.com/rafael-fu2025/folio-ai-notes?tab=readme', 'folio-ai-notes.vercel.app')
    ).toBe('github.com');
    expect(
      extractReferrerHost('https://folio-ai-notes.vercel.app/study', 'folio-ai-notes.vercel.app')
    ).toBe('');
    expect(extractReferrerHost('javascript:alert(1)', 'folio-ai-notes.vercel.app')).toBe('');
  });

  it('masks IPv4 and IPv6 addresses cleanly and hashes visitors deterministically', () => {
    expect(maskIpAddress('203.177.42.89')).toBe('203.177.42.xxx');
    expect(maskIpAddress('::ffff:192.168.1.50')).toBe('192.168.1.xxx');
    expect(maskIpAddress('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe(
      '2001:0db8:85a3::xxxx'
    );
    expect(maskIpAddress('')).toBe('Unknown');

    const h1 = computeVisitorHash('203.177.42.89', 'Chrome', 'Windows');
    const h2 = computeVisitorHash('203.177.42.89', 'Chrome', 'Windows');
    const h3 = computeVisitorHash('203.177.42.90', 'Chrome', 'Windows');
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1.length).toBe(24);
  });

  it('parses traffic ranges and supports /admin/traffic route', () => {
    expect(parseTrafficRange('24h').range).toBe('24h');
    expect(parseTrafficRange('90d').range).toBe('90d');
    expect(parseTrafficRange('invalid').range).toBe('7d');

    expect(pathnameForAdminSection('traffic')).toBe('/admin/traffic');
    expect(adminSectionFromPathname('/admin/traffic')).toBe('traffic');
  });
});
