import net from 'node:net';

/**
 * Client IP extraction with trusted-proxy awareness.
 *
 * Security (F-05): Forwarding headers (`X-Forwarded-For`, `X-Real-IP`) are
 * client-spoofable unless a trusted reverse proxy strips/overwrites them.
 * - Defaults to `0` (ignore forwarding headers) on direct/self-hosted servers
 *   unless `FOLIO_TRUST_PROXY_HOPS` is explicitly configured.
 * - On Vercel (`VERCEL=1`), the platform edge strips/overwrites client IP
 *   headers (`x-vercel-forwarded-for`, `x-forwarded-for`), so 1 trusted hop
 *   is enabled automatically when `FOLIO_TRUST_PROXY_HOPS` is unset.
 */

const MAX_TRUSTED_PROXY_HOPS = 16;

export type ClientIpEnv = Record<string, string | undefined>;

export interface ClientIpOptions {
  /** Number of trusted proxies in front of the app. */
  trustedProxyHops?: number;
  env?: ClientIpEnv;
}

function defaultTrustedProxyHops(env: ClientIpEnv = process.env): number {
  if (env.VERCEL === '1' || Boolean(env.VERCEL_ENV)) return 1;
  return 0;
}

/** Parse FOLIO_TRUST_PROXY_HOPS with safe bounds. Defaults to 0 (or 1 on Vercel). */
export function parseTrustedProxyHops(
  raw: string | undefined | null,
  env: ClientIpEnv = process.env
): number {
  const fallback = defaultTrustedProxyHops(env);
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim().toLowerCase();
  if (!trimmed) return fallback;
  if (trimmed === 'false' || trimmed === 'off' || trimmed === 'no') return 0;
  if (trimmed === 'true' || trimmed === 'on' || trimmed === 'yes') return 1;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, MAX_TRUSTED_PROXY_HOPS);
}

/**
 * Normalize a single forwarded-for token to a canonical IP string.
 * Accepts plain IPv4, IPv6, `[IPv6]`, IPv4 with port, and IPv4-mapped IPv6.
 * Returns null for anything that is not an IP address (e.g. "unknown").
 */
export function normalizeIpToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let ip = raw.trim();
  if (!ip) return null;
  if (ip.startsWith('[')) {
    const end = ip.indexOf(']');
    if (end > 0) ip = ip.slice(1, end);
  } else if (ip.includes('.') && ip.includes(':') && !ip.includes('::')) {
    // IPv4 with an optional :port suffix.
    ip = ip.slice(0, ip.lastIndexOf(':'));
  }
  const family = net.isIP(ip);
  if (!family) return null;
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4) return mapped;
    }
    return lower;
  }
  return ip;
}

/**
 * Extract the client IP from an X-Forwarded-For header value using a
 * right-to-left scan over validated IP entries.
 */
export function extractClientIpFromForwardedFor(
  headerValue: string | null | undefined,
  opts: ClientIpOptions = {}
): string | null {
  const env = opts.env ?? process.env;
  const hops =
    opts.trustedProxyHops ?? parseTrustedProxyHops(env.FOLIO_TRUST_PROXY_HOPS, env);
  if (hops <= 0 || !headerValue) return null;
  const entries = headerValue
    .split(',')
    .map((part) => normalizeIpToken(part))
    .filter((part): part is string => Boolean(part));
  if (entries.length === 0) return null;
  const index = Math.max(0, entries.length - hops);
  return entries[index] ?? null;
}

/**
 * Resolve the client IP for a Request using trusted-proxy settings.
 * - Ignores client-supplied forwarding headers when `trustedProxyHops` is 0.
 * - On Vercel, prefers `x-vercel-forwarded-for` (platform-injected).
 * - Falls back to right-most `x-forwarded-for` / `x-real-ip` only when proxy
 *   headers are trusted; otherwise returns `"direct"` so rotating headers
 *   cannot bypass IP rate limits.
 */
export function getClientIp(req: Request, opts: ClientIpOptions = {}): string {
  const env = opts.env ?? process.env;
  const hops =
    opts.trustedProxyHops ?? parseTrustedProxyHops(env.FOLIO_TRUST_PROXY_HOPS, env);
  if (hops <= 0) return 'unknown';

  if (env.VERCEL === '1' || Boolean(env.VERCEL_ENV)) {
    const vercelForwarded = extractClientIpFromForwardedFor(
      req.headers.get('x-vercel-forwarded-for'),
      { trustedProxyHops: 1, env }
    );
    if (vercelForwarded) return vercelForwarded;
  }

  const forwarded = extractClientIpFromForwardedFor(req.headers.get('x-forwarded-for'), {
    trustedProxyHops: hops,
    env,
  });
  if (forwarded) return forwarded;
  const realIp = normalizeIpToken(req.headers.get('x-real-ip'));
  return realIp || 'unknown';
}
