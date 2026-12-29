import dns from 'node:dns/promises';
import type { LookupOptions } from 'node:dns';
import net from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

export interface LookupAddress {
  address: string;
  family: number;
}

export type LookupFn = (hostname: string) => Promise<LookupAddress[]>;

const defaultLookup: LookupFn = async (hostname) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

const METADATA_HOSTS = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

function ipv4Octets(ip: string): number[] | null {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function isBlockedIpv4(ip: string, allowLocal: boolean): boolean {
  const o = ipv4Octets(ip);
  if (!o) return true;
  const [a, b, c] = o;
  // Always-blocked ranges: unspecified, link-local (incl. cloud metadata), CGNAT,
  // multicast, reserved, documentation, benchmarking.
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a === 255 && b === 255 && c === 255) return true;

  const isPrivateOrLoopback =
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
  if (isPrivateOrLoopback && !allowLocal) return true;
  return false;
}

/**
 * Expand any valid IPv6 literal (including compressed `::` and trailing dotted
 * IPv4 syntax like `::ffff:127.0.0.1` or `::127.0.0.1`) into 8 16-bit hextets.
 */
function expandIpv6Hextets(rawIp: string): number[] | null {
  let ip = rawIp.toLowerCase().split('%')[0];
  // Convert trailing dotted IPv4 segment into two hex groups.
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const o = ipv4Octets(ip.slice(lastColon + 1));
    if (!o) return null;
    const hi = ((o[0] << 8) | o[1]).toString(16);
    const lo = ((o[2] << 8) | o[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;

  const groups = [
    ...left,
    ...new Array<string>(Math.max(0, missing)).fill('0'),
    ...right,
  ];
  if (groups.length !== 8) return null;

  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

function ipv4FromHextets(hi: number, lo: number): string {
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function isBlockedIpv6(rawIp: string, allowLocal: boolean): boolean {
  const h = expandIpv6Hextets(rawIp);
  if (!h) return true;

  const first6Zero =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;

  // ::/128 (unspecified)
  if (first6Zero && h[6] === 0 && h[7] === 0) return true;
  // ::1/128 (loopback)
  if (first6Zero && h[6] === 0 && h[7] === 1) return !allowLocal;
  // Deprecated IPv4-compatible IPv6 ::/96 (e.g. ::7f00:1, ::a00:1, ::c0a8:101) (F-08):
  // Always block non-loopback ::/96 addresses so URL-normalized hex forms can never bypass IPv4 checks.
  if (first6Zero) {
    return true;
  }
  // IPv4-mapped IPv6 ::ffff:0:0/96
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return isBlockedIpv4(ipv4FromHextets(h[6], h[7]), allowLocal);
  }
  // IPv4-translated ::ffff:0:0:0/96 (SIIT)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
    return isBlockedIpv4(ipv4FromHextets(h[6], h[7]), allowLocal);
  }
  // Cloud metadata (AWS IMDSv2 IPv6 ULA fd00:ec2::254)
  if (
    h[0] === 0xfd00 &&
    h[1] === 0x0ec2 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0 &&
    h[6] === 0 &&
    h[7] === 0x0254
  ) {
    return true;
  }
  // Link-local fe80::/10 (always blocked; includes metadata/link-local)
  if ((h[0] & 0xffc0) === 0xfe80) return true;
  // Deprecated site-local fec0::/10
  if ((h[0] & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((h[0] & 0xff00) === 0xff00) return true;
  // Unique local fc00::/7 (private)
  if ((h[0] & 0xfe00) === 0xfc00) return !allowLocal;
  // Documentation 2001:db8::/32
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true;
  // 6to4 (2002::/16), Teredo (2001::/32), NAT64 well-known & local-use (64:ff9b::/96, 64:ff9b:1::/48)
  if (h[0] === 0x2002) return true;
  if (h[0] === 0x2001 && h[1] === 0x0000) return true;
  if (h[0] === 0x0064 && h[1] === 0xff9b) return true;
  // Discard-only 100::/64
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
  return false;
}

/**
 * Returns true when an IP address must not be contacted.
 * allowLocal permits loopback/private ranges (needed for local AI servers),
 * but link-local/cloud-metadata and reserved ranges are always blocked.
 */
export function isBlockedIp(ip: string, allowLocal = false): boolean {
  const normalized = ip.trim().replace(/^\[|\]$/g, '');
  const family = net.isIP(normalized);
  if (family === 4) return isBlockedIpv4(normalized, allowLocal);
  if (family === 6) return isBlockedIpv6(normalized, allowLocal);
  return true;
}

export interface ValidateUrlOptions {
  allowLocal?: boolean;
  lookup?: LookupFn;
}

export interface ValidatedTarget {
  url: URL;
  /** The hostname exactly as it must be resolved for this connection. */
  hostname: string;
  /** Every address returned by the validated lookup (all must be allowed). */
  addresses: LookupAddress[];
}

/**
 * Resolve and validate a URL, returning the resolved addresses so the caller
 * can pin the connection to the exact addresses that were validated. This
 * closes the DNS-rebinding window between validation and connection.
 */
export async function resolveValidatedTarget(
  rawUrl: string,
  opts: ValidateUrlOptions = {}
): Promise<ValidatedTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError('Invalid URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError('Only http and https URLs are allowed.');
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError('URLs with embedded credentials are not allowed.');
  }
  if (!url.hostname) {
    throw new UnsafeUrlError('URL is missing a hostname.');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (METADATA_HOSTS.has(hostname)) {
    throw new UnsafeUrlError('This host is not allowed.');
  }

  const allowLocal = Boolean(opts.allowLocal);
  const lookup = opts.lookup || defaultLookup;
  let addresses: LookupAddress[];
  const literalFamily = net.isIP(hostname);
  if (literalFamily) {
    addresses = [{ address: hostname, family: literalFamily }];
  } else {
    try {
      addresses = await lookup(hostname);
    } catch {
      throw new UnsafeUrlError('Could not resolve hostname.');
    }
  }
  if (!addresses.length) {
    throw new UnsafeUrlError('Could not resolve hostname.');
  }
  for (const addr of addresses) {
    if (isBlockedIp(addr.address, allowLocal)) {
      throw new UnsafeUrlError('The destination address is not allowed.');
    }
  }
  return { url, hostname, addresses };
}

export async function validateOutboundUrl(rawUrl: string, opts: ValidateUrlOptions = {}): Promise<URL> {
  const { url } = await resolveValidatedTarget(rawUrl, opts);
  return url;
}

/**
 * Build an undici Agent whose connector only ever connects to the addresses
 * that were already validated for `hostname`. Any other hostname (for example
 * one reached via a redirect that bypassed revalidation) is rejected.
 */
function createPinnedAgent(target: ValidatedTarget): Agent {
  const allowed = target.addresses.slice();
  return new Agent({
    connect: {
      lookup: (
        hostname: string,
        options: LookupOptions,
        callback: (
          err: NodeJS.ErrnoException | null,
          address: string | Array<{ address: string; family: number }>,
          family?: number
        ) => void
      ) => {
        const normalized = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
        if (normalized !== target.hostname) {
          const err = new Error(
            'Hostname does not match the validated destination.'
          ) as NodeJS.ErrnoException;
          err.code = 'ENOTFOUND';
          callback(err, '');
          return;
        }
        const wantsAll = typeof options === 'object' && options !== null && options.all === true;
        if (wantsAll) {
          callback(
            null,
            allowed.map((a) => ({ address: a.address, family: a.family }))
          );
        } else {
          const first = allowed[0];
          callback(null, first.address, first.family);
        }
      },
    },
  });
}

/**
 * Validate an admin-configured AI endpoint URL with provider-aware policy:
 * - custom: public internet only
 * - local: loopback/private LAN allowed (Ollama/LM Studio), metadata still blocked
 */
export async function validateAiEndpoint(rawUrl: string, provider: string, lookup?: LookupFn): Promise<URL> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || trimmed === 'configured-by-admin') {
    throw new UnsafeUrlError('A valid endpoint URL is required.');
  }
  return validateOutboundUrl(trimmed, { allowLocal: provider === 'local', lookup });
}

export interface SafeFetchOptions {
  allowLocal?: boolean;
  timeoutMs?: number;
  maxRedirects?: number;
  headers?: HeadersInit;
  method?: string;
  body?: BodyInit | null;
  signal?: AbortSignal;
  lookup?: LookupFn;
  fetchImpl?: typeof fetch;
  allowedContentTypes?: string[];
  maxBytes?: number;
}

export interface SafeFetchResponse {
  response: Response;
  finalUrl: string;
  cleanup: () => void;
}

export interface SafeFetchResult {
  ok: boolean;
  status: number;
  headers: Headers;
  contentType: string;
  finalUrl: string;
  buffer: Buffer;
  text: string;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Validate the destination and follow redirects manually (revalidating each hop).
 * Every hop is pinned to the exact addresses that passed validation by using an
 * undici Agent with a custom `lookup` that refuses any other hostname, closing
 * the DNS-rebinding window between validation and connection.
 * Returns the raw Response; callers MUST invoke cleanup() when done with the body.
 */
export async function safeFetchResponse(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResponse> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const maxRedirects = opts.maxRedirects ?? 5;
  const fetchImpl = opts.fetchImpl || (undiciFetch as unknown as typeof fetch);
  const allowLocal = Boolean(opts.allowLocal);

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const external = opts.signal;
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
  }
  let activeAgent: Agent | null = null;
  const cleanup = () => {
    clearTimeout(timer);
    external?.removeEventListener('abort', onExternalAbort);
    if (activeAgent) {
      const agent = activeAgent;
      activeAgent = null;
      void agent.close().catch(() => {});
    }
  };

const SENSITIVE_REDIRECT_HEADERS = [
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'cookie',
];

function stripSensitiveHeadersForCrossOriginRedirect(headers: Headers): Headers {
  const next = new Headers(headers);
  for (const name of SENSITIVE_REDIRECT_HEADERS) {
    next.delete(name);
  }
  return next;
}

  try {
    let currentTarget = await resolveValidatedTarget(rawUrl, {
      allowLocal,
      lookup: opts.lookup,
    });
    let method = opts.method || 'GET';
    let body = opts.body;
    let currentHeaders = opts.headers ? new Headers(opts.headers) : undefined;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      // A fresh agent per hop pins the connection to the addresses validated for
      // that hop. It is closed in cleanup() once the response body is finished.
      const previousAgent = activeAgent;
      activeAgent = createPinnedAgent(currentTarget);
      const response = await fetchImpl(currentTarget.url.toString(), {
        method,
        headers: currentHeaders,
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
        redirect: 'manual',
        signal: controller.signal,
        dispatcher: activeAgent,
      } as RequestInit & { dispatcher?: Agent });
      if (previousAgent) {
        void previousAgent.close().catch(() => {});
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location');
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        if (!location) throw new UnsafeUrlError('Redirect response is missing a Location header.');
        if (hop === maxRedirects) throw new UnsafeUrlError('Too many redirects.');
        const previousOrigin = currentTarget.url.origin;
        currentTarget = await resolveValidatedTarget(new URL(location, currentTarget.url).toString(), {
          allowLocal,
          lookup: opts.lookup,
        });
        // Strip credentials/API keys whenever a redirect crosses origins (F-09).
        if (currentHeaders && currentTarget.url.origin !== previousOrigin) {
          currentHeaders = stripSensitiveHeadersForCrossOriginRedirect(currentHeaders);
        }
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
        }
        continue;
      }

      return { response, finalUrl: currentTarget.url.toString(), cleanup };
    }
    throw new UnsafeUrlError('Too many redirects.');
  } catch (err) {
    cleanup();
    if (timedOut) throw new Error('Request timed out.');
    throw err;
  }
}

async function readResponseBuffer(response: Response, maxBytes: number): Promise<Buffer> {
  const lenHeader = response.headers.get('content-length');
  if (lenHeader) {
    const len = Number(lenHeader);
    if (Number.isFinite(len) && len > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // ignore
      }
      throw new UnsafeUrlError('Response exceeds the maximum allowed size.');
    }
  }
  if (!response.body) {
    const arr = Buffer.from(await response.arrayBuffer());
    if (arr.byteLength > maxBytes) throw new UnsafeUrlError('Response exceeds the maximum allowed size.');
    return arr;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        throw new UnsafeUrlError('Response exceeds the maximum allowed size.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

export async function safeFetchBuffer(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const { response, finalUrl, cleanup } = await safeFetchResponse(rawUrl, opts);
  try {
    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (opts.allowedContentTypes?.length) {
      const allowed = opts.allowedContentTypes.map((t) => t.toLowerCase());
      if (!contentType || !allowed.includes(contentType)) {
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        throw new UnsafeUrlError(`Unsupported content type: ${contentType || 'unknown'}`);
      }
    }
    const buffer = await readResponseBuffer(response, maxBytes);
    return {
      ok: response.ok,
      status: response.status,
      headers: response.headers,
      contentType,
      finalUrl,
      buffer,
      text: buffer.toString('utf8'),
    };
  } finally {
    cleanup();
  }
}
