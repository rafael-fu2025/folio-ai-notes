import { AiConfig } from '@/lib/types';
import {
  safeFetchBuffer,
  safeFetchResponse,
  validateAiEndpoint,
  UnsafeUrlError,
} from '@/lib/safeFetch';
import {
  deriveChatCompletionsUrls,
  getCandidateApiKeys,
  isKeyFailoverError,
} from '@/lib/ai/provider';
import {
  isVisionUnsupportedStatus,
  stripImagesFromMessages,
} from '@/lib/ai/contentParts';
import {
  getAiTelemetryContext,
  recordAiRequest,
  wrapStreamResponseWithTelemetry,
} from '@/lib/ai/telemetry';
import type {
  AgentToolCallRequest,
  AgentToolDefinition,
  StreamChunk,
  ToolChatRequest,
  ToolChatResponse,
} from '@/lib/ai/agentTypes';

const DEFAULT_TIMEOUT_MS = 45_000;
const STREAM_TIMEOUT_MS = 120_000;
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 200;

function retryBackoffMs(attempt: number): number {
  if (process.env.VITEST === 'true') return RETRY_DELAY_MS;
  return attempt === 0 ? 750 : 2000;
}

function formatUpstreamStatusError(status: number): string {
  if (status === 530) {
    return 'AI tunnel disconnected (HTTP 530). Check that your AI gateway tunnel is running and try again.';
  }
  return `AI endpoint returned HTTP ${status}.`;
}
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function buildAuthHeaders(key: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function isEndpointAllowed(config: AiConfig): Promise<boolean> {
  const endpoint = (config?.endpointUrl || '').trim();
  if (!endpoint || endpoint === 'configured-by-admin') return false;
  try {
    await validateAiEndpoint(endpoint, config.provider || 'custom');
    return true;
  } catch {
    return false;
  }
}

function buildPayload(config: AiConfig, req: ToolChatRequest, stream: boolean): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: config.model?.trim() || 'llama3.2',
    temperature:
      typeof req.temperature === 'number'
        ? req.temperature
        : Number.isFinite(config.temperature)
        ? config.temperature
        : 0.3,
    max_tokens: req.maxTokens ?? 2048,
    messages: req.messages,
  };
  if (stream) payload.stream = true;
  if (req.tools && req.tools.length > 0) {
    payload.tools = req.tools;
    payload.tool_choice = req.toolChoice || 'auto';
  }
  return payload;
}

interface RawToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface RawChoiceDelta {
  content?: unknown;
  tool_calls?: RawToolCallDelta[];
}

interface RawStreamJson {
  choices?: Array<{
    delta?: RawChoiceDelta;
    message?: {
      content?: unknown;
      tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
    };
    text?: unknown;
    finish_reason?: string | null;
  }>;
  message?: { content?: unknown };
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object') {
        const rec = part as { text?: unknown; content?: unknown };
        if (typeof rec.text === 'string') return rec.text;
        if (typeof rec.content === 'string') return rec.content;
      }
      return '';
    })
    .join('');
}

/**
 * Parse one SSE JSON frame from an OpenAI-compatible chat completion stream.
 * Returns text deltas, tool-call deltas, and finish reason. Pure & unit-tested.
 */
export function parseToolStreamJson(jsonStr: string): StreamChunk | null {
  if (!jsonStr || jsonStr === '[DONE]') return null;
  let parsed: RawStreamJson;
  try {
    parsed = JSON.parse(jsonStr) as RawStreamJson;
  } catch {
    return null;
  }
  const choice = parsed.choices?.[0];
  if (!choice) return null;

  const chunk: StreamChunk = {};
  const delta = choice.delta;
  const message = choice.message;

  const text = delta?.content !== undefined ? contentToText(delta.content) : '';
  const messageText = message?.content !== undefined ? contentToText(message.content) : '';
  const fallbackText = typeof choice.text === 'string' ? choice.text : '';
  if (text) chunk.textDelta = text;
  else if (messageText) chunk.textDelta = messageText;
  else if (fallbackText) chunk.textDelta = fallbackText;

  // Non-streaming shape embedded in a JSON response (provider ignored stream:true):
  // callers use parseToolJsonResponse for that case, so ignore message.tool_calls here.
  const toolDeltas = delta?.tool_calls;
  if (Array.isArray(toolDeltas)) {
    const mapped = toolDeltas
      .filter((d) => d && typeof d === 'object')
      .map((d) => ({
        index: typeof d.index === 'number' ? d.index : 0,
        id: d.id,
        name: d.function?.name,
        argumentsDelta: d.function?.arguments,
      }));
    if (mapped.length > 0) chunk.toolCallDeltas = mapped;
  }

  if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
    chunk.finishReason = choice.finish_reason;
  }
  return chunk;
}

/** Parse a complete (non-streaming) chat completion JSON payload with tool calls. */
export function parseToolJsonResponse(data: unknown): {
  content: string;
  toolCalls: AgentToolCallRequest[];
  finishReason: string | null;
} {
  const obj = (data || {}) as RawStreamJson;
  const choice = obj.choices?.[0];
  const content =
    contentToText(choice?.message?.content) ||
    contentToText(choice?.delta?.content) ||
    contentToText(choice?.text) ||
    contentToText(obj.message?.content) ||
    '';
  const toolCalls: AgentToolCallRequest[] = [];
  const rawCalls = choice?.message?.tool_calls;
  if (Array.isArray(rawCalls)) {
    rawCalls.forEach((tc, idx) => {
      const name = tc?.function?.name || '';
      if (!name) return;
      const rawArgs = tc?.function?.arguments;
      let args: Record<string, unknown> = {};
      if (typeof rawArgs === 'string' && rawArgs.trim()) {
        try {
          const parsed = JSON.parse(rawArgs);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            args = parsed as Record<string, unknown>;
          }
        } catch {
          args = {};
        }
      } else if (rawArgs && typeof rawArgs === 'object') {
        args = rawArgs as Record<string, unknown>;
      }
      toolCalls.push({
        id: typeof tc?.id === 'string' && tc.id ? tc.id : `call_${idx}_${Date.now()}`,
        name,
        arguments: args,
      });
    });
  }
  return {
    content,
    toolCalls,
    finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
  };
}

/**
 * Accumulator for streamed tool_call deltas (arguments arrive in fragments).
 * Returns sorted complete tool calls once the stream round finishes.
 */
export class ToolCallAccumulator {
  private byIndex = new Map<number, { id: string; name: string; args: string }>();

  ingest(delta: { index: number; id?: string; name?: string; argumentsDelta?: string }): void {
    const idx = Number.isFinite(delta.index) ? delta.index : 0;
    const cur = this.byIndex.get(idx) || { id: '', name: '', args: '' };
    if (delta.id) cur.id = delta.id;
    if (delta.name) cur.name += delta.name;
    if (delta.argumentsDelta) cur.args += delta.argumentsDelta;
    this.byIndex.set(idx, cur);
  }

  /** Parse finalize arguments safely; malformed JSON yields empty args. */
  finalize(): AgentToolCallRequest[] {
    const out: AgentToolCallRequest[] = [];
    for (const idx of Array.from(this.byIndex.keys()).sort((a, b) => a - b)) {
      const cur = this.byIndex.get(idx)!;
      if (!cur.name) continue;
      let args: Record<string, unknown> = {};
      if (cur.args.trim()) {
        try {
          const parsed = JSON.parse(cur.args);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            args = parsed as Record<string, unknown>;
          }
        } catch {
          args = {};
        }
      }
      out.push({
        id: cur.id || `call_${idx}_${Date.now()}`,
        name: cur.name,
        arguments: args,
      });
    }
    return out;
  }

  clear(): void {
    this.byIndex.clear();
  }
}

export interface ToolStreamOpenResult {
  ok: boolean;
  response?: Response;
  /** Releases the underlying fetch resources (timeout timer, connection). */
  cleanup?: () => void;
  error?: string;
  status?: number;
}

/**
 * Open a streaming chat completion with optional tool definitions.
 * Same failover behavior as the plain provider stream (URL candidates, key
 * failover, retries), plus `tools` / `tool_choice` in the payload.
 */
export async function openToolChatStream(
  config: AiConfig,
  req: ToolChatRequest
): Promise<ToolStreamOpenResult> {
  const startedAt = Date.now();
  const ctx = getAiTelemetryContext();
  const modelId = (config.model || '').trim() || 'unknown';
  const res = await openToolChatStreamInternal(config, req);
  if (res.ok && res.response) {
    return {
      ...res,
      response: wrapStreamResponseWithTelemetry(res.response, {
        startedAt,
        userId: ctx?.userId ?? null,
        feature: ctx?.feature ?? 'chat',
        modelId,
        provider: config.provider || '',
      }),
    };
  }
  if (res.status !== 499) {
    recordAiRequest({
      userId: ctx?.userId ?? null,
      feature: ctx?.feature ?? 'chat',
      modelId,
      provider: config.provider || '',
      outcome: res.status === 504 ? 'timeout' : 'error',
      httpStatus: res.status ?? null,
      latencyMs: Date.now() - startedAt,
      errorSummary: res.error || '',
    });
  }
  return res;
}

async function openToolChatStreamInternal(
  config: AiConfig,
  req: ToolChatRequest
): Promise<ToolStreamOpenResult> {
  if (!(await isEndpointAllowed(config))) {
    return { ok: false, status: 400, error: 'AI endpoint is not configured or not allowed.' };
  }
  const endpoint = (config.endpointUrl || '').trim();
  const candidates = deriveChatCompletionsUrls(endpoint);
  if (candidates.length === 0) {
    return { ok: false, status: 400, error: 'No AI endpoint URL configured.' };
  }
  const apiKeys = getCandidateApiKeys(config);
  const payload = JSON.stringify(buildPayload(config, req, true));
  // Fallback body without image parts for text-only models; only built when
  // the server rejects multimodal content.
  const textOnlyReq = stripImagesFromMessages(req);
  const textOnlyPayload = JSON.stringify(buildPayload(config, textOnlyReq, true));
  let visionRejected = false;

  let lastError: ToolStreamOpenResult = { ok: false, status: 502, error: 'Could not reach AI endpoint.' };
  const signal = req.signal;

  urlLoop: for (let i = 0; i < candidates.length; i++) {
    const url = candidates[i];
    for (let k = 0; k < apiKeys.length; k++) {
      const headers = buildAuthHeaders(apiKeys[k], {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      });
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        if (signal?.aborted) {
          return { ok: false, status: 499, error: 'Request was cancelled.' };
        }
        let opened: { response: Response; cleanup: () => void };
        try {
          opened = await safeFetchResponse(url, {
            method: 'POST',
            headers,
            body: visionRejected ? textOnlyPayload : payload,
            allowLocal: config.provider === 'local',
            timeoutMs: STREAM_TIMEOUT_MS,
            signal,
          });
        } catch (err) {
          if (signal?.aborted) {
            return { ok: false, status: 499, error: 'Request was cancelled.' };
          }
          if (err instanceof UnsafeUrlError) {
            lastError = { ok: false, status: 502, error: 'Endpoint URL is not allowed.' };
            break urlLoop;
          }
          const timeout = err instanceof Error && /timed out/i.test(err.message);
          lastError = timeout
            ? { ok: false, status: 504, error: 'AI request timed out.' }
            : { ok: false, status: 502, error: 'Could not reach AI endpoint.' };
          if (timeout) return lastError;
          if (attempt >= MAX_RETRIES) {
            if (i < candidates.length - 1) continue urlLoop;
            return lastError;
          }
          try {
            await sleep(retryBackoffMs(attempt), signal);
          } catch {
            return { ok: false, status: 499, error: 'Request was cancelled.' };
          }
          continue;
        }

        const { response, cleanup } = opened;
        if (response.ok) {
          const contentType = (response.headers.get('content-type') || '').toLowerCase();
          const acceptable =
            contentType === '' ||
            contentType.includes('text/event-stream') ||
            contentType.includes('application/json') ||
            contentType.includes('application/x-ndjson') ||
            contentType.includes('text/plain');
          if (!acceptable) {
            try {
              await response.body?.cancel();
            } catch {
              // ignore
            }
            cleanup();
            return { ok: false, status: 502, error: 'AI endpoint returned an unexpected content type.' };
          }
          return { ok: true, response, cleanup };
        }

        let detail = '';
        try {
          detail = (await response.text()).slice(0, 500);
        } catch {
          // ignore
        }
        cleanup();
        const status = response.status;
        lastError = { ok: false, status, error: formatUpstreamStatusError(status) };
        // Some local models/proxies reject image parts in multipart content.
        // Retry once without images so the answer still works.
        if (!visionRejected && isVisionUnsupportedStatus(status, detail)) {
          visionRejected = true;
          attempt -= 1;
          continue;
        }
        const failover = isKeyFailoverError(status, detail);
        if (failover && k < apiKeys.length - 1) break;
        if (status >= 500 && attempt < MAX_RETRIES) {
          try {
            await sleep(retryBackoffMs(attempt), signal);
          } catch {
            return { ok: false, status: 499, error: 'Request was cancelled.' };
          }
          continue;
        }
        if ((status === 404 || status === 405) && i < candidates.length - 1) continue urlLoop;
        if (apiKeys.length > 1 && failover) {
          return {
            ok: false,
            status,
            error: `All ${apiKeys.length} configured API keys hit quota/auth limits (last: HTTP ${status}).`,
          };
        }
        return lastError;
      }
    }
  }
  return lastError;
}

/**
 * Non-streaming tool-capable chat completion. Useful for tests and fallbacks.
 */
export async function requestToolChat(
  config: AiConfig,
  req: ToolChatRequest
): Promise<ToolChatResponse> {
  const startedAt = Date.now();
  const ctx = getAiTelemetryContext();
  const modelId = (config.model || '').trim() || 'unknown';
  const res = await requestToolChatInternal(config, req);
  if (res.status !== 499) {
    const hasOutput = Boolean(
      (res.content && res.content.trim()) || (res.toolCalls && res.toolCalls.length > 0)
    );
    const outcome = res.ok
      ? hasOutput
        ? 'ok'
        : 'empty'
      : res.status === 504
      ? 'timeout'
      : 'error';
    recordAiRequest({
      userId: ctx?.userId ?? null,
      feature: ctx?.feature ?? 'chat',
      modelId,
      provider: config.provider || '',
      outcome,
      httpStatus: res.ok ? 200 : res.status ?? null,
      latencyMs: Date.now() - startedAt,
      errorSummary: res.ok ? (hasOutput ? '' : 'Empty completion.') : res.error || '',
    });
  }
  return res;
}

async function requestToolChatInternal(
  config: AiConfig,
  req: ToolChatRequest
): Promise<ToolChatResponse> {
  if (!(await isEndpointAllowed(config))) {
    return { ok: false, status: 400, error: 'AI endpoint is not configured or not allowed.' };
  }
  const endpoint = (config.endpointUrl || '').trim();
  const candidates = deriveChatCompletionsUrls(endpoint);
  if (candidates.length === 0) {
    return { ok: false, status: 400, error: 'No AI endpoint URL configured.' };
  }
  const apiKeys = getCandidateApiKeys(config);
  const payload = JSON.stringify(buildPayload(config, req, false));
  const textOnlyReq = stripImagesFromMessages(req);
  const textOnlyPayload = JSON.stringify(buildPayload(config, textOnlyReq, false));
  let visionRejected = false;
  const signal = req.signal;

  let lastError: ToolChatResponse = { ok: false, status: 502, error: 'Could not reach AI endpoint.' };
  urlLoop: for (let i = 0; i < candidates.length; i++) {
    const url = candidates[i];
    for (let k = 0; k < apiKeys.length; k++) {
      const headers = buildAuthHeaders(apiKeys[k], { 'Content-Type': 'application/json' });
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        if (signal?.aborted) return { ok: false, status: 499, error: 'Request was cancelled.' };
        let fetched;
        try {
          fetched = await safeFetchBuffer(url, {
            method: 'POST',
            headers,
            body: visionRejected ? textOnlyPayload : payload,
            allowLocal: config.provider === 'local',
            timeoutMs: DEFAULT_TIMEOUT_MS,
            maxBytes: MAX_RESPONSE_BYTES,
            signal,
          });
        } catch (err) {
          if (signal?.aborted) return { ok: false, status: 499, error: 'Request was cancelled.' };
          if (err instanceof UnsafeUrlError) {
            lastError = { ok: false, status: 502, error: 'Endpoint URL is not allowed.' };
            break urlLoop;
          }
          const timeout = err instanceof Error && /timed out/i.test(err.message);
          lastError = timeout
            ? { ok: false, status: 504, error: 'AI request timed out.' }
            : { ok: false, status: 502, error: 'Could not reach AI endpoint.' };
          if (timeout) return lastError;
          if (attempt >= MAX_RETRIES) {
            if (i < candidates.length - 1) continue urlLoop;
            return lastError;
          }
          try {
            await sleep(retryBackoffMs(attempt), signal);
          } catch {
            return { ok: false, status: 499, error: 'Request was cancelled.' };
          }
          continue;
        }
        if (fetched.ok) {
          let data: unknown;
          try {
            data = JSON.parse(fetched.text);
          } catch {
            return { ok: false, status: 502, error: 'The AI endpoint returned an invalid response.' };
          }
          const parsed = parseToolJsonResponse(data);
          return {
            ok: true,
            content: parsed.content,
            toolCalls: parsed.toolCalls,
            finishReason: parsed.finishReason || undefined,
          };
        }
        const status = fetched.status;
        const detail = fetched.text.slice(0, 500);
        lastError = { ok: false, status, error: formatUpstreamStatusError(status) };
        if (!visionRejected && isVisionUnsupportedStatus(status, detail)) {
          visionRejected = true;
          attempt -= 1;
          continue;
        }
        const failover = isKeyFailoverError(status, detail);
        if (failover && k < apiKeys.length - 1) break;
        if (status >= 500 && attempt < MAX_RETRIES) {
          try {
            await sleep(retryBackoffMs(attempt), signal);
          } catch {
            return { ok: false, status: 499, error: 'Request was cancelled.' };
          }
          continue;
        }
        if ((status === 404 || status === 405) && i < candidates.length - 1) continue urlLoop;
        if (apiKeys.length > 1 && failover) {
          return {
            ok: false,
            status,
            error: `All ${apiKeys.length} configured API keys hit quota/auth limits (last: HTTP ${status}).`,
          };
        }
        return lastError;
      }
    }
  }
  return lastError;
}
