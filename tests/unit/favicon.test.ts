import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  clearFaviconCache,
  decodeDataUri,
  getFaviconForUrl,
  parseIconLinks,
  sniffImageType,
} from '@/lib/favicon';

// Tiny valid-enough image payloads (magic bytes are what the sniffer checks).
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const ICO = Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10, 0x00, 0x00]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>');

describe('sniffImageType', () => {
  it('recognizes common favicon image formats', () => {
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(ICO)).toBe('image/x-icon');
    expect(sniffImageType(SVG)).toBe('image/svg+xml');
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageType(Buffer.from('GIF89a....'))).toBe('image/gif');
    expect(sniffImageType(Buffer.from('RIFF\x00\x00\x00\x00WEBP'))).toBe('image/webp');
  });

  it('rejects HTML, text and empty payloads (soft-404s are not icons)', () => {
    expect(sniffImageType(Buffer.from('<!doctype html><html></html>'))).toBeNull();
    expect(sniffImageType(Buffer.from('Not Found'))).toBeNull();
    expect(sniffImageType(Buffer.alloc(0))).toBeNull();
    expect(sniffImageType(Buffer.from([0x00, 0x01]))).toBeNull();
  });

  it('accepts SVG with a leading BOM/XML declaration', () => {
    expect(sniffImageType(Buffer.from('\uFEFF<?xml version="1.0"?><svg></svg>'))).toBe('image/svg+xml');
  });
});

describe('parseIconLinks', () => {
  it('finds icon links in priority order and resolves relative URLs', () => {
    const html = `<html><head>
      <link rel="apple-touch-icon" href="/apple-touch.png">
      <link rel="shortcut icon" href="favicon.ico">
      <link rel="icon" type="image/png" href="/static/icon.png">
      <link rel="mask-icon" href="/mask.svg">
      <link rel="stylesheet" href="/x.css">
    </head></html>`;
    expect(parseIconLinks(html, 'https://example.com/docs/page')).toEqual([
      // "favicon.ico" is relative to the page (/docs/page) → /docs/favicon.ico
      'https://example.com/docs/favicon.ico',
      'https://example.com/static/icon.png',
      'https://example.com/apple-touch.png',
    ]);
  });

  it('ignores non-http schemes and keeps data: URIs', () => {
    const html = `<link rel="icon" href="javascript:alert(1)">
      <link rel="icon" href="data:image/png;base64,AAAA">
      <link rel="icon" href="//cdn.example.com/i.ico">`;
    expect(parseIconLinks(html, 'https://example.com/')).toEqual([
      'data:image/png;base64,AAAA',
      'https://cdn.example.com/i.ico',
    ]);
  });

  it('returns nothing when there are no icon links', () => {
    expect(parseIconLinks('<html><head><title>x</title></head></html>', 'https://example.com')).toEqual([]);
  });
});

describe('decodeDataUri', () => {
  it('decodes base64 and URL-encoded image data URIs', () => {
    const b64 = decodeDataUri(`data:image/png;base64,${PNG.toString('base64')}`);
    expect(b64?.contentType).toBe('image/png');
    expect(b64?.data.equals(PNG)).toBe(true);

    const svg = decodeDataUri('data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E');
    expect(svg?.contentType).toBe('image/svg+xml');
    expect(svg?.data.toString('utf8')).toBe('<svg></svg>');
  });

  it('rejects non-image data URIs and malformed payloads', () => {
    expect(decodeDataUri('data:text/html,<h1>hi</h1>')).toBeNull();
    expect(decodeDataUri('data:image/png;base64,')).toBeNull();
    expect(decodeDataUri('not a data uri')).toBeNull();
  });
});

describe('getFaviconForUrl against a local mock web', () => {
  let server: http.Server;
  let baseUrl: string;
  const hits: string[] = [];
  let icoStatus = 200;
  let pageHtml = '<html><head><link rel="icon" href="/assets/site.png"></head></html>';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hits.push(req.url || '/');
      if (req.url === '/favicon.ico') {
        if (icoStatus === 404) {
          res.writeHead(404, { 'content-type': 'text/html' });
          res.end('<html>not found</html>');
          return;
        }
        res.writeHead(200, { 'content-type': 'image/x-icon' });
        res.end(ICO);
        return;
      }
      if (req.url === '/assets/site.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(PNG);
        return;
      }
      if (req.url === '/docs') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(pageHtml);
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('nope');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    clearFaviconCache();
    hits.length = 0;
    icoStatus = 200;
    pageHtml = '<html><head><link rel="icon" href="/assets/site.png"></head></html>';
  });

  it('serves /favicon.ico when the site has one and caches it', async () => {
    const icon = await getFaviconForUrl(`${baseUrl}/docs`, { allowLocal: true });
    expect(icon?.contentType).toBe('image/x-icon');
    expect(hits).toEqual(['/favicon.ico']);
    await getFaviconForUrl(`${baseUrl}/other-page`, { allowLocal: true });
    expect(hits).toEqual(['/favicon.ico']); // cache hit per origin
  });

  it('falls back to the page <link rel="icon"> when /favicon.ico is missing', async () => {
    icoStatus = 404;
    const icon = await getFaviconForUrl(`${baseUrl}/docs`, { allowLocal: true });
    expect(icon?.contentType).toBe('image/png');
    expect(icon?.data.equals(PNG)).toBe(true);
    expect(hits).toEqual(['/favicon.ico', '/docs', '/assets/site.png']);
  });

  it('caches a miss briefly instead of refetching on every render', async () => {
    icoStatus = 404;
    pageHtml = '<html><head><title>no icon</title></head></html>';
    expect(await getFaviconForUrl(`${baseUrl}/docs`, { allowLocal: true })).toBeNull();
    const afterFirst = hits.length;
    expect(await getFaviconForUrl(`${baseUrl}/docs`, { allowLocal: true })).toBeNull();
    expect(hits.length).toBe(afterFirst);
  });

  it('rejects non-http URLs and private hosts unless local is allowed', async () => {
    expect(await getFaviconForUrl('ftp://example.com/x')).toBeNull();
    expect(await getFaviconForUrl('not a url')).toBeNull();
    expect(await getFaviconForUrl(`${baseUrl}/docs`)).toBeNull(); // loopback blocked by default
  });
});
