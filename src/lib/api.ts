import { ZodError, type ZodType } from 'zod';
import { getClientIp } from './clientIp';

export class HttpError extends Error {
  readonly status: number;
  readonly headers?: Record<string, string>;

  constructor(status: number, message: string, headers?: Record<string, string>) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.headers = headers;
  }
}

export class AuthError extends HttpError {
  constructor(status: 401 | 403 = 401, message?: string) {
    super(status, message || (status === 401 ? 'Authentication required.' : 'Admin access required.'));
  }
}

export class ValidationError extends HttpError {
  constructor(message = 'Invalid request.') {
    super(400, message);
  }
}

export class NotFoundError extends HttpError {
  constructor(message = 'Not found.') {
    super(404, message);
  }
}

export class PayloadTooLargeError extends HttpError {
  constructor(message = 'Request body is too large.') {
    super(413, message);
  }
}

export class TooManyRequestsError extends HttpError {
  constructor(message = 'Too many requests. Please try again later.', retryAfterSeconds?: number) {
    const headers: Record<string, string> | undefined =
      retryAfterSeconds && retryAfterSeconds > 0
        ? { 'Retry-After': String(Math.ceil(retryAfterSeconds)) }
        : undefined;
    super(429, message, headers);
  }
}

export function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(headers || {}),
    },
  });
}

function formatZodError(error: ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'Invalid request.';
  const path = issue.path.length ? `${issue.path.join('.')}: ` : '';
  return `${path}${issue.message}`;
}

/**
 * Convert any thrown error into a safe JSON HTTP response.
 * Internal details are logged server-side and never sent to clients.
 */
export function apiError(error: unknown): Response {
  if (error instanceof HttpError) {
    return jsonResponse({ error: error.message }, error.status, error.headers);
  }
  if (error instanceof ZodError) {
    return jsonResponse({ error: formatZodError(error) }, 400);
  }
  console.error('[api] Unhandled error:', error);
  return jsonResponse({ error: 'Internal server error.' }, 500);
}

export function getContentLength(req: Request): number | null {
  const raw = req.headers.get('content-length');
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function requireContentLength(req: Request, maxBytes: number): number | null {
  const length = getContentLength(req);
  if (length !== null && length > maxBytes) {
    throw new PayloadTooLargeError();
  }
  return length;
}

export async function readBodyBufferWithLimit(req: Request, maxBytes: number): Promise<Buffer> {
  requireContentLength(req, maxBytes);
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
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
          // ignore cancel errors
        }
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

export async function readBodyTextWithLimit(req: Request, maxBytes: number): Promise<string> {
  const buf = await readBodyBufferWithLimit(req, maxBytes);
  return buf.toString('utf8');
}

/**
 * Stream-cap a multipart/form-data request before parsing so chunked uploads
 * without a Content-Length header cannot exhaust server memory (F-06 / F-15).
 * Adds a small overhead allowance for multipart boundaries/headers.
 */
export async function readFormDataWithLimit(
  req: Request,
  maxBytes: number,
  overheadBytes = 256 * 1024
): Promise<FormData> {
  const contentType = req.headers.get('content-type') || '';
  const bodyBuf = await readBodyBufferWithLimit(req, maxBytes + overheadBytes);
  try {
    const boundedReq = new Request(req.url, {
      method: req.method,
      headers: { 'content-type': contentType },
      body: new Uint8Array(bodyBuf),
    });
    return await boundedReq.formData();
  } catch {
    throw new ValidationError('Invalid multipart form data.');
  }
}

export async function readJson<T>(req: Request, schema: ZodType<T>, maxBytes = 1_000_000): Promise<T> {
  const text = await readBodyTextWithLimit(req, maxBytes);
  if (!text.trim()) {
    throw new ValidationError('Request body must be valid JSON.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ValidationError('Request body must be valid JSON.');
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new ValidationError(formatZodError(result.error));
  }
  return result.data;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Body limit for AI configuration payloads. Model logos are embedded as data
 * URLs (up to ~700 KB each for legacy uploads), so several configured models
 * can easily exceed the default 1 MB JSON limit.
 */
export const AI_CONFIG_MAX_REQUEST_BYTES = 16 * 1024 * 1024;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

export function parseUuidParam(value: string | null | undefined, name = 'id'): string {
  if (!isUuid(value)) {
    throw new ValidationError(`${name} must be a valid UUID.`);
  }
  return (value as string).trim().toLowerCase();
}

export function parseIntParam(
  value: string | null | undefined,
  opts: { name?: string; min?: number; max?: number; defaultValue?: number } = {}
): number {
  const { name = 'value', min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER, defaultValue } = opts;
  if (value === null || value === undefined || value === '') {
    if (defaultValue !== undefined) return defaultValue;
    throw new ValidationError(`${name} is required.`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new ValidationError(`${name} must be an integer.`);
  }
  if (n < min || n > max) {
    throw new ValidationError(`${name} must be between ${min} and ${max}.`);
  }
  return n;
}

export function getRequestIp(req: Request): string {
  return getClientIp(req);
}

function getExtraAllowedOriginHosts(): Set<string> {
  const raw = `${process.env.ALLOWED_DEV_ORIGINS || ''},${process.env.ALLOWED_ORIGINS || ''}`;
  const hosts = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim().toLowerCase();
    if (!trimmed || trimmed.includes('*')) continue;
    try {
      const host = trimmed.includes('://') ? new URL(trimmed).host : trimmed.replace(/\/+$/, '');
      if (host) hosts.add(host);
    } catch {
      // ignore malformed entries
    }
  }
  return hosts;
}

/**
 * Basic CSRF defense for cookie-authenticated mutating requests.
 * Browsers send Origin on cross-site POST/PATCH/PUT/DELETE; reject mismatches.
 */
export function assertSameOrigin(req: Request): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;

  const secFetchSite = req.headers.get('sec-fetch-site');
  if (secFetchSite === 'cross-site') {
    throw new AuthError(403, 'Cross-origin request rejected.');
  }

  const origin = req.headers.get('origin');
  if (!origin) return; // non-browser clients (curl, server-to-server) do not send Origin
  if (origin === 'null') {
    throw new AuthError(403, 'Cross-origin request rejected.');
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    throw new AuthError(403, 'Cross-origin request rejected.');
  }

  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase();
  const rawHost = (req.headers.get('host') || new URL(req.url).host).toLowerCase();
  const host = forwardedHost || rawHost;
  const extraHosts = getExtraAllowedOriginHosts();

  // Some dev tunnels (e.g. VS Code Dev Tunnels) rewrite Origin to the local
  // backend Host while putting the public tunnel hostname in X-Forwarded-Host.
  const tunnelRewroteOrigin =
    Boolean(forwardedHost) && extraHosts.has(forwardedHost!) && originHost === rawHost;

  if (originHost !== host && !extraHosts.has(originHost) && !tunnelRewroteOrigin) {
    throw new AuthError(403, 'Cross-origin request rejected.');
  }
}

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}
