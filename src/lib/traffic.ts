import crypto from 'node:crypto';

export interface ParsedGeo {
  country: string;
  region: string;
  city: string;
}

export interface ParsedUserAgent {
  browser: string;
  os: string;
  deviceType: 'desktop' | 'mobile' | 'tablet';
  isBot: boolean;
}

const BOT_UA_RE =
  /bot|crawler|spider|slurp|bingpreview|facebookexternalhit|whatsapp|telegrambot|discordbot|twitterbot|linkedinbot|headlesschrome|phantomjs|lighthouse|pagespeed|pingdom|uptimerobot|vercel-screenshot|curl\/|wget\/|python-requests|go-http-client|axios\/|node-fetch/i;

function safeDecodeHeader(value: string | null | undefined, maxLen = 80): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  return decoded.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

/**
 * Extract country, region, and city from Vercel (or Cloudflare) edge geo headers.
 */
export function parseGeoFromHeaders(headers: Headers): ParsedGeo {
  const rawCountry =
    headers.get('x-vercel-ip-country') ||
    headers.get('cf-ipcountry') ||
    '';
  const country = safeDecodeHeader(rawCountry, 8).toUpperCase();
  const region = safeDecodeHeader(headers.get('x-vercel-ip-country-region'), 32);
  const city = safeDecodeHeader(headers.get('x-vercel-ip-city'), 80);

  return {
    country: /^[A-Z]{2}$/.test(country) && country !== 'XX' && country !== 'T1' ? country : '',
    region,
    city,
  };
}

/**
 * Lightweight user-agent classifier (zero external deps).
 */
export function parseUserAgent(rawUa: string | null | undefined): ParsedUserAgent {
  const ua = String(rawUa || '').trim();
  if (!ua) {
    return { browser: 'Unknown', os: 'Unknown', deviceType: 'desktop', isBot: true };
  }
  const isBot = BOT_UA_RE.test(ua);

  let deviceType: 'desktop' | 'mobile' | 'tablet' = 'desktop';
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(ua)) {
    deviceType = 'tablet';
  } else if (/mobile|iphone|ipod|android.*mobile|windows phone|blackberry/i.test(ua)) {
    deviceType = 'mobile';
  }

  let os = 'Other';
  if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/windows nt/i.test(ua)) os = 'Windows';
  else if (/mac os x|macintosh/i.test(ua)) os = 'macOS';
  else if (/cros/i.test(ua)) os = 'ChromeOS';
  else if (/linux/i.test(ua)) os = 'Linux';

  let browser = 'Other';
  if (/edg\//i.test(ua)) browser = 'Edge';
  else if (/opr\/|opera/i.test(ua)) browser = 'Opera';
  else if (/brave/i.test(ua)) browser = 'Brave';
  else if (/firefox\/|fxios\//i.test(ua)) browser = 'Firefox';
  else if (/chrome\/|crios\//i.test(ua)) browser = 'Chrome';
  else if (/safari\//i.test(ua)) browser = 'Safari';

  return { browser, os, deviceType, isBot };
}

/**
 * Sanitize a visited path: keep pathname only (strip query/hash),
 * redact private share tokens, and clamp length.
 */
export function sanitizeVisitPath(rawPath: string | null | undefined): string {
  const raw = String(rawPath || '/').trim();
  if (!raw) return '/';
  let pathname = raw;
  try {
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      pathname = new URL(raw).pathname;
    } else {
      pathname = raw.split(/[?#]/)[0] || '/';
    }
  } catch {
    pathname = '/';
  }
  if (!pathname.startsWith('/')) pathname = `/${pathname}`;
  pathname = pathname.replace(/\/{2,}/g, '/');
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');

  // Never log raw private share tokens in analytics
  if (/^\/share\/[^/]+/i.test(pathname)) {
    return '/share/[token]';
  }
  if (/^\/notebook\/[^/]+/i.test(pathname)) {
    return '/notebook/[name]';
  }
  return pathname.slice(0, 200);
}

/**
 * Extract only the external hostname from a Referer header (never full query URLs).
 */
export function extractReferrerHost(
  rawReferrer: string | null | undefined,
  ownHost?: string | null
): string {
  const raw = String(rawReferrer || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    const own = String(ownHost || '')
      .toLowerCase()
      .replace(/:\d+$/, '');
    if (!host || (own && host === own)) return '';
    return host.slice(0, 120);
  } catch {
    return '';
  }
}

/**
 * Deterministic pseudonymous visitor fingerprint for unique-visitor counting
 * without setting tracking cookies.
 */
export function computeVisitorHash(ip: string, browser: string, os: string): string {
  const secret =
    process.env.FOLIO_ENCRYPTION_KEY?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    'folio-visitor-salt-v1';
  return crypto
    .createHmac('sha256', secret)
    .update(`${ip.trim().toLowerCase()}|${browser}|${os}`)
    .digest('hex')
    .slice(0, 24);
}

/**
 * Mask an IPv4 or IPv6 address for privacy-friendly default display.
 */
export function maskIpAddress(rawIp: string | null | undefined): string {
  const ip = String(rawIp || '').trim();
  if (!ip || ip === 'unknown') return 'Unknown';
  const clean = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) {
    const parts = clean.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.xxx`;
  }
  if (clean.includes(':')) {
    const parts = clean.split(':').filter(Boolean);
    if (parts.length >= 2) {
      return `${parts.slice(0, Math.min(3, parts.length)).join(':')}::xxxx`;
    }
    return '::xxxx';
  }
  return 'Unknown';
}

export type TrafficRange = '24h' | '7d' | '30d' | '90d';

export function parseTrafficRange(raw: string | null | undefined): {
  range: TrafficRange;
  intervalSql: string;
  bucketDays: number;
} {
  switch (String(raw || '').toLowerCase()) {
    case '24h':
      return { range: '24h', intervalSql: '24 hours', bucketDays: 1 };
    case '30d':
      return { range: '30d', intervalSql: '30 days', bucketDays: 30 };
    case '90d':
      return { range: '90d', intervalSql: '90 days', bucketDays: 90 };
    case '7d':
    default:
      return { range: '7d', intervalSql: '7 days', bucketDays: 7 };
  }
}
