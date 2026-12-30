import { safeFetchBuffer, UnsafeUrlError, validateOutboundUrl } from '@/lib/safeFetch';
import { extractReadablePage } from '@/lib/readablePage';
import { serperKeyFormatError } from '@/lib/webSearchConfig';
import { getAiTelemetryContext, recordAiRequest } from '@/lib/ai/telemetry';
import {
  orderCandidateKeys,
  recordKeyFailure,
  recordKeySuccess,
  type KeyRotationStrategy,
} from '@/lib/keyRotation';

export { serperKeyFormatError };

/**
 * Web search (Serper) and page reading for the assistant's web tools.
 * All outbound requests go through safeFetch (SSRF/DNS-rebinding protected).
 */

export const SERPER_SEARCH_URL = 'https://google.serper.dev/search';
const MAX_SERPER_RESPONSE_BYTES = 512 * 1024;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const DEFAULT_SEARCH_TIMEOUT_MS = 12_000;
const DEFAULT_PAGE_TIMEOUT_MS = 12_000;
const MAX_QUERY_CHARS = 400;

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  /** Publisher/date line when Serper provides one (e.g. "Jan 5, 2025 — ..."). */
  meta?: string;
}

export interface WebSearchResponse {
  query: string;
  results: WebSearchResult[];
  /** The "answer box" snippet when Serper returns one (a direct answer to the query). */
  answerBox?: string;
  /** Related questions ("People also ask") as short question strings. */
  relatedQuestions?: string[];
}

/** Thrown when the Serper key is missing or rejected; callers turn this into a tool error. */
export class WebSearchError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'WebSearchError';
    this.status = status;
  }
}

/** The `message` field Serper puts in error bodies ("Unauthorized.", "Not enough credits", …). */
function serperErrorMessage(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as { message?: unknown };
    return typeof parsed.message === 'string' && parsed.message.trim()
      ? parsed.message.trim().slice(0, 160)
      : null;
  } catch {
    return null;
  }
}

interface SerperOrganic {
  title?: unknown;
  link?: unknown;
  snippet?: unknown;
  date?: unknown;
  source?: unknown;
}

interface SerperResponse {
  organic?: SerperOrganic[];
  answerBox?: { answer?: unknown; snippet?: unknown; title?: unknown; link?: unknown };
  peopleAlsoAsk?: Array<{ question?: unknown }>;
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Parse a Serper `/search` JSON body into our compact result shape. */
export function parseSerperResults(payload: unknown, query: string, limit = 6): WebSearchResponse {
  const data = (payload && typeof payload === 'object' ? payload : {}) as SerperResponse;
  const organic = Array.isArray(data.organic) ? data.organic : [];
  const results: WebSearchResult[] = [];
  for (const item of organic) {
    const url = httpUrl(item?.link);
    if (!url) continue;
    const title = cleanText(item?.title, 200) || url;
    const snippet = cleanText(item?.snippet, 600);
    const metaParts = [cleanText(item?.source, 80), cleanText(item?.date, 80)].filter(Boolean);
    results.push({ title, url, snippet, ...(metaParts.length ? { meta: metaParts.join(' · ') } : {}) });
    if (results.length >= limit) break;
  }

  const answerBoxRaw = data.answerBox;
  let answerBox: string | undefined;
  if (answerBoxRaw && typeof answerBoxRaw === 'object') {
    const text = cleanText(answerBoxRaw.answer, 600) || cleanText(answerBoxRaw.snippet, 600);
    if (text) {
      const source = cleanText(answerBoxRaw.title, 120);
      const link = httpUrl(answerBoxRaw.link);
      answerBox = `${text}${source ? ` — ${source}` : ''}${link ? ` (${link})` : ''}`;
    }
  }

  const relatedQuestions = (Array.isArray(data.peopleAlsoAsk) ? data.peopleAlsoAsk : [])
    .map((q) => cleanText(q?.question, 200))
    .filter(Boolean)
    .slice(0, 5);

  return {
    query,
    results,
    ...(answerBox ? { answerBox } : {}),
    ...(relatedQuestions.length ? { relatedQuestions } : {}),
  };
}

export interface SerperSearchOptions {
  /** Primary key (kept for callers/tests that pass a single key). */
  apiKey?: string;
  /**
   * Ordered candidate keys: primary first, then backups. Tried in order when a
   * key is rejected, rate-limited or out of credits. When omitted, `apiKey` is
   * used as the only candidate.
   */
  apiKeys?: string[];
  /** Multi-key routing strategy (failover, sticky, round_robin, random, least_used). */
  keyStrategy?: KeyRotationStrategy;
  /** Override the endpoint (tests use a local mock server). */
  endpointUrl?: string;
  /** Allow loopback endpoints (only for local mock servers in tests). */
  allowLocalEndpoint?: boolean;
  timeoutMs?: number;
  /** Serper supports "gl" (country) and "hl" (language); optional. */
  gl?: string;
  hl?: string;
  /** Optional telemetry attribution (defaults to active AsyncLocalStorage user). */
  telemetry?: { userId?: string | null; feature?: string };
}

/** Ordered, deduped, non-empty Serper keys from the options. */
export function candidateSerperKeys(opts: Pick<SerperSearchOptions, 'apiKey' | 'apiKeys'>): string[] {
  const out: string[] = [];
  for (const raw of [opts.apiKey, ...(opts.apiKeys || [])]) {
    const key = (raw || '').trim();
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

/** True when a Serper response means "try the next key" (bad key, quota, rate limit, credits). */
export function isSerperKeyFailoverStatus(status: number): boolean {
  return status === 401 || status === 402 || status === 403 || status === 429;
}

/**
 * Run a Serper web search. Returns compact, sanitized results; throws
 * WebSearchError on auth/quota/transport failures so the tool can report them.
 * With several keys configured, a key that is rejected / rate-limited / out of
 * credits is skipped and the next one is tried (same rotation as the AI and
 * transcription keys).
 */
export async function searchWeb(
  query: string,
  limit: number,
  opts: SerperSearchOptions
): Promise<WebSearchResponse> {
  const cleanQuery = (query || '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_CHARS);
  if (!cleanQuery) throw new WebSearchError('Search query is required.');
  const rawKeys = candidateSerperKeys(opts);
  if (rawKeys.length === 0) {
    throw new WebSearchError(
      'Web search is not configured. Ask an admin to add a Serper API key in Admin Console → Web Search.'
    );
  }
  const keys = orderCandidateKeys('serper', rawKeys, opts.keyStrategy);

  const endpoint = opts.endpointUrl || SERPER_SEARCH_URL;
  const body: Record<string, unknown> = { q: cleanQuery, num: Math.min(10, Math.max(1, limit)) };
  if (opts.gl) body.gl = opts.gl;
  if (opts.hl) body.hl = opts.hl;

  const startedAt = Date.now();
  const telemetryUserId = opts.telemetry?.userId ?? getAiTelemetryContext()?.userId ?? null;
  const telemetryFeature = opts.telemetry?.feature || 'web_search';
  const recordSearch = (
    outcome: 'ok' | 'empty' | 'error' | 'timeout',
    httpStatus: number | null,
    errorSummary?: string
  ) => {
    recordAiRequest({
      userId: telemetryUserId,
      feature: telemetryFeature,
      modelId: 'serper-search',
      provider: 'serper',
      outcome,
      httpStatus,
      latencyMs: Date.now() - startedAt,
      errorSummary: errorSummary || '',
    });
  };

  let lastError: WebSearchError | null = null;
  for (let i = 0; i < keys.length; i++) {
    const apiKey = keys[i];
    const isLastKey = i === keys.length - 1;

    let result;
    try {
      result = await safeFetchBuffer(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-KEY': apiKey,
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        allowLocal: Boolean(opts.allowLocalEndpoint),
        timeoutMs: opts.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS,
        maxBytes: MAX_SERPER_RESPONSE_BYTES,
      });
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        recordSearch('error', null, 'Web search endpoint is not allowed.');
        throw new WebSearchError('Web search endpoint is not allowed.');
      }
      const isTimeout = err instanceof Error && /timed out/i.test(err.message);
      const msg = isTimeout ? 'Web search timed out.' : 'Could not reach the web search service.';
      recordSearch(isTimeout ? 'timeout' : 'error', isTimeout ? 504 : null, msg);
      throw new WebSearchError(msg);
    }

    if (result.status === 401 || result.status === 403 || result.status === 402) {
      const detail = serperErrorMessage(result.text);
      const formatIssue = serperKeyFormatError(apiKey);
      const keyLabel = keys.length > 1 ? `Serper API key #${i + 1}` : 'Serper API key';
      // A wrong-provider key gets a specific hint; otherwise point at the console.
      const hint = formatIssue
        ? ` ${formatIssue}`
        : ' Check the key in Admin Console → Web Search.';
      lastError = new WebSearchError(
        `The ${keyLabel} was rejected${detail ? ` (HTTP ${result.status}: ${detail})` : ` (HTTP ${result.status})`}.${hint}`,
        result.status
      );
      recordKeyFailure('serper', apiKey, {
        exhausted: result.status === 402 || /credit|quota|balance/i.test(detail || ''),
      });
      // Try the next key when this one is rejected / out of credits.
      if (!isLastKey) continue;
      recordSearch('error', result.status, lastError.message);
      throw lastError;
    }
    if (result.status === 429) {
      lastError = new WebSearchError(
        keys.length > 1
          ? `Web search key #${i + 1} hit its rate limit (HTTP 429).`
          : 'The web search rate limit was reached. Try again shortly.',
        429
      );
      recordKeyFailure('serper', apiKey, { exhausted: false });
      if (!isLastKey) continue;
      recordSearch('error', 429, lastError.message);
      throw lastError;
    }
    if (!result.ok) {
      const msg = `Web search failed (HTTP ${result.status}).`;
      recordSearch('error', result.status, msg);
      throw new WebSearchError(msg, result.status);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(result.text);
    } catch {
      const msg = 'The web search service returned an unreadable response.';
      recordSearch('error', result.status, msg);
      throw new WebSearchError(msg);
    }
    recordKeySuccess('serper', apiKey);
    recordSearch('ok', result.status);
    return parseSerperResults(payload, cleanQuery, limit);
  }

  recordSearch('error', lastError?.status ?? null, lastError?.message || 'Web search failed.');
  throw lastError ?? new WebSearchError('Web search failed.');
}

export interface FetchedPage {
  url: string;
  title: string;
  /** Readable text, or the raw text for plain-text responses. */
  content: string;
  contentType: string;
  truncated: boolean;
}

/**
 * Fetch a public web page and return its readable text. SSRF-protected via
 * safeFetchBuffer; HTML is reduced to readable Markdown-ish text (scripts,
 * forms and navigation stripped) and capped at maxChars.
 */
export async function fetchWebPage(
  rawUrl: string,
  opts: {
    maxChars?: number;
    timeoutMs?: number;
    allowLocal?: boolean;
    telemetry?: { userId?: string | null; feature?: string };
  } = {}
): Promise<FetchedPage> {
  const maxChars = opts.maxChars ?? 12_000;
  const startedAt = Date.now();
  const telemetryUserId = opts.telemetry?.userId ?? getAiTelemetryContext()?.userId ?? null;
  const telemetryFeature = opts.telemetry?.feature || 'web_fetch';
  const recordFetch = (
    outcome: 'ok' | 'empty' | 'error' | 'timeout',
    httpStatus: number | null,
    errorSummary?: string
  ) => {
    recordAiRequest({
      userId: telemetryUserId,
      feature: telemetryFeature,
      modelId: 'web-fetch',
      provider: 'web-fetch',
      outcome,
      httpStatus,
      latencyMs: Date.now() - startedAt,
      errorSummary: errorSummary || '',
    });
  };

  let url: URL;
  try {
    url = await validateOutboundUrl(rawUrl, { allowLocal: Boolean(opts.allowLocal) });
  } catch (err) {
    const message = err instanceof UnsafeUrlError ? err.message : 'Invalid URL.';
    if (/resolve hostname/i.test(message)) {
      let host = rawUrl;
      try {
        host = new URL(rawUrl).hostname;
      } catch {
        // keep the raw value
      }
      const errMsg = `Could not find the site "${host}" (the domain does not exist). Check the address or search the web for the right URL first.`;
      recordFetch('error', null, errMsg);
      throw new WebSearchError(errMsg);
    }
    const errMsg = `This URL cannot be opened: ${message}`;
    recordFetch('error', null, errMsg);
    throw new WebSearchError(errMsg);
  }

  let result;
  try {
    result = await safeFetchBuffer(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        'User-Agent': 'Folio-AI-Assistant/1.0 (+web page reader)',
      },
      allowLocal: Boolean(opts.allowLocal),
      timeoutMs: opts.timeoutMs ?? DEFAULT_PAGE_TIMEOUT_MS,
      maxBytes: MAX_PAGE_BYTES,
    });
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      const errMsg = `This URL cannot be opened: ${err.message}`;
      recordFetch('error', null, errMsg);
      throw new WebSearchError(errMsg);
    }
    const isTimeout = err instanceof Error && /timed out/i.test(err.message);
    const errMsg = isTimeout ? 'The page took too long to respond.' : 'Could not fetch the page.';
    recordFetch(isTimeout ? 'timeout' : 'error', isTimeout ? 504 : null, errMsg);
    throw new WebSearchError(errMsg);
  }

  if (!result.ok) {
    const errMsg = `The page returned HTTP ${result.status}.`;
    recordFetch('error', result.status, errMsg);
    throw new WebSearchError(errMsg, result.status);
  }
  const contentType = result.contentType || '';
  const isHtml = contentType === 'text/html' || contentType === 'application/xhtml+xml' || contentType === '';
  const isText = contentType.startsWith('text/');

  if (isHtml) {
    const page = extractReadablePage(result.text, url.toString(), { maxChars });
    recordFetch('ok', result.status);
    return {
      url: url.toString(),
      title: page.title,
      content: page.markdown,
      contentType: contentType || 'text/html',
      truncated: page.truncated,
    };
  }
  if (isText) {
    const text = result.text.replace(/\r\n?/g, '\n').trim();
    const truncated = text.length > maxChars;
    recordFetch('ok', result.status);
    return {
      url: url.toString(),
      title: url.hostname,
      content: truncated ? text.slice(0, maxChars).trim() : text,
      contentType,
      truncated,
    };
  }
  const errMsg = `This URL is not a readable web page (${contentType || 'unknown type'}).`;
  recordFetch('error', result.status, errMsg);
  throw new WebSearchError(errMsg);
}
