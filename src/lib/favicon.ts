import { parse as parseHtml } from 'node-html-parser';
import { safeFetchBuffer, safeFetchResponse } from '@/lib/safeFetch';

/**
 * Website favicons for web citations. Fetched server-side through safeFetch
 * (SSRF / DNS-rebinding protected) and cached in memory per site, so the
 * browser never calls third-party favicon services and cited domains are not
 * leaked to anyone else.
 */

const MAX_FAVICON_BYTES = 256 * 1024;
/** Only the <head> of a page is needed to find its <link rel="icon"> tags. */
const MAX_HTML_HEAD_BYTES = 160 * 1024;
const MAX_DATA_URI_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 6_000;
const POSITIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const MAX_ICON_CANDIDATES = 4;

const FAVICON_USER_AGENT =
  'Mozilla/5.0 (compatible; FolioFavicon/1.0; +https://folio.local)';

export interface FaviconResult {
  data: Buffer;
  contentType: string;
}

export interface GetFaviconOptions {
  /** Allow loopback/private hosts (tests only; the API route never sets this). */
  allowLocal?: boolean;
  timeoutMs?: number;
}

/**
 * Identify an image by its magic bytes. Returns the matching MIME type, or
 * null for anything that is not a supported image (HTML soft-404s, text, …).
 */
export function sniffImageType(buf: Buffer): string | null {
  if (!buf || buf.length < 4) return null;
  // ICO: reserved=0, type=1 (icon), count>=1
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return 'image/x-icon';
  // PNG
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF87a / GIF89a
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'image/gif';
  // JPEG
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // WEBP (RIFF....WEBP)
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  // BMP
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  // SVG (served with a sandbox CSP; scripts never run when shown in <img>)
  const head = buf
    .subarray(0, Math.min(buf.length, 512))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml';
  }
  return null;
}

/**
 * Extract favicon candidates from an HTML document, in priority order:
 * `<link rel="icon">` (including "shortcut icon"), then apple-touch-icon, then
 * apple-touch-icon-precomposed. Relative hrefs resolve against `baseUrl`.
 */
export function parseIconLinks(html: string, baseUrl: string): string[] {
  const root = parseHtml(html);
  const found: Array<{ href: string; priority: number }> = [];
  for (const el of root.querySelectorAll('link[href]')) {
    const rel = (el.getAttribute('rel') || '').toLowerCase().trim();
    const href = (el.getAttribute('href') || '').trim();
    if (!href || !rel) continue;
    const tokens = rel.split(/\s+/);
    if (tokens.includes('mask-icon')) continue;
    let priority = -1;
    if (tokens.includes('icon')) priority = 0;
    else if (tokens.includes('apple-touch-icon')) priority = 1;
    else if (tokens.includes('apple-touch-icon-precomposed')) priority = 2;
    if (priority < 0) continue;

    let absolute: string | null = null;
    if (/^data:/i.test(href)) {
      absolute = href;
    } else {
      try {
        const resolved = new URL(href, baseUrl);
        if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
          absolute = resolved.toString();
        }
      } catch {
        absolute = null;
      }
    }
    if (absolute) found.push({ href: absolute, priority });
  }
  found.sort((a, b) => a.priority - b.priority);
  const out: string[] = [];
  for (const f of found) {
    if (!out.includes(f.href)) out.push(f.href);
  }
  return out.slice(0, MAX_ICON_CANDIDATES);
}

/** Decode a `data:image/...` URI into an image, or null when invalid/too big. */
export function decodeDataUri(uri: string): FaviconResult | null {
  const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(uri.trim());
  if (!match) return null;
  const isBase64 = Boolean(match[2]);
  const payload = match[3] || '';
  let data: Buffer;
  try {
    data = isBase64
      ? Buffer.from(payload.replace(/\s+/g, ''), 'base64')
      : Buffer.from(decodeURIComponent(payload), 'utf8');
  } catch {
    return null;
  }
  if (data.length === 0 || data.length > MAX_DATA_URI_BYTES) return null;
  const contentType = sniffImageType(data);
  return contentType ? { data, contentType } : null;
}

async function fetchImage(url: string, opts: GetFaviconOptions): Promise<FaviconResult | null> {
  if (/^data:/i.test(url)) return decodeDataUri(url);
  try {
    const res = await safeFetchBuffer(url, {
      method: 'GET',
      headers: {
        Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        'User-Agent': FAVICON_USER_AGENT,
      },
      allowLocal: Boolean(opts.allowLocal),
      timeoutMs: opts.timeoutMs ?? FETCH_TIMEOUT_MS,
      maxBytes: MAX_FAVICON_BYTES,
    });
    if (!res.ok) return null;
    const contentType = sniffImageType(res.buffer);
    if (!contentType) return null;
    return { data: res.buffer, contentType };
  } catch {
    return null;
  }
}

/** Read the first part of a page's HTML (enough for the <head>) without downloading the whole page. */
async function fetchHtmlHead(
  url: string,
  opts: GetFaviconOptions
): Promise<{ html: string; finalUrl: string } | null> {
  let opened;
  try {
    opened = await safeFetchResponse(url, {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        'User-Agent': FAVICON_USER_AGENT,
      },
      allowLocal: Boolean(opts.allowLocal),
      timeoutMs: opts.timeoutMs ?? FETCH_TIMEOUT_MS,
    });
  } catch {
    return null;
  }
  const { response, finalUrl, cleanup } = opened;
  try {
    if (!response.ok) return null;
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.includes('html')) return null;
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (reader) {
      while (total < MAX_HTML_HEAD_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      if (total >= MAX_HTML_HEAD_BYTES) {
        await reader.cancel().catch(() => {});
      }
    }
    const html = Buffer.concat(chunks.map((c) => Buffer.from(c)))
      .subarray(0, MAX_HTML_HEAD_BYTES)
      .toString('utf8');
    return { html, finalUrl: finalUrl || url };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

async function discoverIcons(pageUrl: string, opts: GetFaviconOptions): Promise<FaviconResult | null> {
  const page = await fetchHtmlHead(pageUrl, opts);
  if (!page) return null;
  for (const candidate of parseIconLinks(page.html, page.finalUrl)) {
    const icon = await fetchImage(candidate, opts);
    if (icon) return icon;
  }
  return null;
}

interface CacheEntry {
  icon: FaviconResult | null;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<FaviconResult | null>>();

function remember(key: string, icon: FaviconResult | null): void {
  cache.delete(key);
  cache.set(key, { icon, expiresAt: Date.now() + (icon ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS) });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Clear the in-memory favicon cache (tests). */
export function clearFaviconCache(): void {
  cache.clear();
  inflight.clear();
}

/**
 * Resolve a website's favicon: try `/favicon.ico` first, then scan the page's
 * <head> for `<link rel="icon">` tags. Cached per origin; failures are cached
 * briefly so a missing favicon does not re-fetch on every render.
 */
export async function getFaviconForUrl(
  pageUrl: string,
  opts: GetFaviconOptions = {}
): Promise<FaviconResult | null> {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const key = `${url.origin}${opts.allowLocal ? '|local' : ''}`;

  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.icon;

  const pending = inflight.get(key);
  if (pending) return pending;

  const task = (async () => {
    let icon = await fetchImage(`${url.origin}/favicon.ico`, opts);
    if (!icon) icon = await discoverIcons(url.toString(), opts);
    remember(key, icon);
    return icon;
  })().finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}
