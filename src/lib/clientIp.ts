import net from 'node:net';

/**
 * Client IP extraction with trusted-proxy awareness.
 *
 * Next.js (Node runtime) sets `X-Forwarded-For` to the peer socket address when
 * the header is absent, and leaves it untouched when a client supplies one.
 * When a reverse proxy is in front, the proxy appends (or overwrites) the
 * header. The right-most entries are therefore the only ones a client cannot
 * forge: we scan right-to-left and take the entry `trustedProxyHops` positions
 * from the right (Express `trust proxy` semantics).
 *
 * Deployment guidance:
 * - Direct connection / single reverse proxy: `FOLIO_TRUST_PROXY_HOPS=1` (default).
 * - CDN + load balancer: `FOLIO_TRUST_PROXY_HOPS=2`.
 * - Configure your edge proxy to overwrite `X-Forwarded-For` (or append the
 *   observed client address) and block direct access to the app port.
 * - Set `FOLIO_TRUST_PROXY_HOPS=0` to ignore forwarding headers completely
 *   (every caller then shares one "unknown" bucket).
 */

const MAX_TRUSTED_PROXY_HOPS = 16;

export interface ClientIpOptions {
  /** Number of trusted proxies in front of the app. Defaults to FOLIO_TRUST_PROXY_HOPS (1). */
  trustedProxyHops?: number;
}

/** Parse FOLIO_TRUST_PROXY_HOPS with safe bounds. Defaults to 1. */
export function parseTrustedProxyHops(raw: string | undefined | null): number {
  if (raw === undefined || raw === null) return 1;
  const trimmed = String(raw).trim().toLowerCase();
  if (!trimmed) return 1;
  if (trimmed === 'false' || trimmed === 'off' || trimmed === 'no') return 0;
  if (trimmed === 'true' || trimmed === 'on' || trimmed === 'yes') return 1;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 1;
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
  const hops = opts.trustedProxyHops ?? parseTrustedProxyHops(process.env.FOLIO_TRUST_PROXY_HOPS);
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
 * Falls back to X-Real-IP (only when proxy headers are trusted), then "unknown".
 */
export function getClientIp(req: Request, opts: ClientIpOptions = {}): string {
  const hops = opts.trustedProxyHops ?? parseTrustedProxyHops(process.env.FOLIO_TRUST_PROXY_HOPS);
  if (hops <= 0) return 'unknown';
  const forwarded = extractClientIpFromForwardedFor(req.headers.get('x-forwarded-for'), {
    trustedProxyHops: hops,
  });
  if (forwarded) return forwarded;
  const realIp = normalizeIpToken(req.headers.get('x-real-ip'));
  return realIp || 'unknown';
}
