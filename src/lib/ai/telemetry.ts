import { AsyncLocalStorage } from 'node:async_hooks';
import { getPool } from '@/lib/db';

export type AiRequestOutcome = 'ok' | 'empty' | 'error' | 'timeout';

export const SERVICE_API_FEATURES = [
  'tts',
  'web_search',
  'web_fetch',
  'transcription',
] as const;

export type ServiceApiFeature = (typeof SERVICE_API_FEATURES)[number];

export function isServiceApiFeature(
  feature: string | null | undefined
): feature is ServiceApiFeature {
  return (
    feature === 'tts' ||
    feature === 'web_search' ||
    feature === 'web_fetch' ||
    feature === 'transcription'
  );
}

export function formatServiceModelLabel(modelId: string, configuredDisplayName?: string): string {
  if (configuredDisplayName) return configuredDisplayName;
  if (modelId === 'serper-search') return 'Serper Search API';
  if (modelId === 'web-fetch') return 'Web Page Reader';
  if (modelId.startsWith('fish:')) return `Fish Audio (${modelId.slice(5)})`;
  if (modelId.startsWith('elevenlabs:')) return `ElevenLabs (${modelId.slice(11)})`;
  return modelId;
}

export interface AiTelemetryContext {
  userId?: string | null;
  feature: string;
}

export interface AiTelemetryRecord {
  userId?: string | null;
  feature: string;
  modelId: string;
  provider?: string;
  outcome: AiRequestOutcome;
  httpStatus?: number | null;
  latencyMs: number;
  firstTokenMs?: number | null;
  errorSummary?: string | null;
}

const telemetryStorage = new AsyncLocalStorage<AiTelemetryContext>();

/** Run a function with user + feature attribution for downstream AI provider calls. */
export function runWithAiTelemetryContext<T>(ctx: AiTelemetryContext, fn: () => T): T {
  return telemetryStorage.run(ctx, fn);
}

export function getAiTelemetryContext(): AiTelemetryContext | undefined {
  return telemetryStorage.getStore();
}

export function sanitizeTelemetryError(raw: string | null | undefined): string {
  if (!raw) return '';
  return String(raw)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,})\b/g, '[redacted]')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 240);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Persist one AI request telemetry record asynchronously without ever blocking
 * or throwing on the request path. Stores metadata only — never prompts or note text.
 */
export function recordAiRequest(record: AiTelemetryRecord): void {
  // Never hit Postgres during unit tests or when no DB URL is configured.
  if (process.env.VITEST === 'true' || !process.env.DATABASE_URL) return;

  const modelId = (record.modelId || '').trim().slice(0, 200);
  if (!modelId) return;

  const userId =
    typeof record.userId === 'string' && UUID_RE.test(record.userId) ? record.userId : null;
  const feature = (record.feature || 'ai').trim().slice(0, 64) || 'ai';
  const provider = (record.provider || '').trim().slice(0, 40);
  const outcome: AiRequestOutcome =
    record.outcome === 'ok' ||
    record.outcome === 'empty' ||
    record.outcome === 'timeout' ||
    record.outcome === 'error'
      ? record.outcome
      : 'error';
  const httpStatus =
    typeof record.httpStatus === 'number' && Number.isFinite(record.httpStatus)
      ? Math.max(0, Math.min(999, Math.round(record.httpStatus)))
      : null;
  const latencyMs = Math.max(0, Math.min(3_600_000, Math.round(record.latencyMs || 0)));
  const firstTokenMs =
    typeof record.firstTokenMs === 'number' && Number.isFinite(record.firstTokenMs)
      ? Math.max(0, Math.min(3_600_000, Math.round(record.firstTokenMs)))
      : null;
  const errorSummary = sanitizeTelemetryError(record.errorSummary);

  void (async () => {
    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO ai_request_logs
           (user_id, feature, model_id, provider, outcome, http_status, latency_ms, first_token_ms, error_summary)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [userId, feature, modelId, provider, outcome, httpStatus, latencyMs, firstTokenMs, errorSummary]
      );
      // Probabilistic rolling retention (30 days) to keep Supabase Free Tier lean.
      if (Math.random() < 0.02) {
        await pool.query(
          `DELETE FROM ai_request_logs WHERE created_at < now() - interval '30 days'`
        );
      }
    } catch {
      // Telemetry is strictly best-effort and must never disrupt user requests.
    }
  })();
}

/**
 * Heuristically detect whether a streamed SSE/JSON chunk carries actual model
 * output (text delta, reasoning delta, tool call, or non-empty JSON content)
 * rather than empty keepalives, role-only deltas, or `[DONE]`.
 */
export function chunkHasModelOutput(text: string): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed === 'data: [DONE]' || trimmed === '[DONE]') return false;
  // OpenAI-compatible SSE / JSON payloads with non-empty content, text, reasoning, or tool calls
  if (/"(?:content|text|reasoning_content|reasoning)"\s*:\s*"[^"]+"/i.test(trimmed)) {
    return true;
  }
  if (/"tool_calls"\s*:\s*\[[^\]]+\]/i.test(trimmed)) {
    return true;
  }
  // Plain text / non-SSE fallback responses
  if (!trimmed.startsWith('data:') && !trimmed.startsWith(':') && !trimmed.startsWith('{')) {
    return true;
  }
  return false;
}

/**
 * Wrap a streaming HTTP `Response` in a zero-buffering pass-through stream that
 * measures time-to-first-token, total latency, and whether any output arrived.
 */
export function wrapStreamResponseWithTelemetry(
  response: Response,
  meta: {
    startedAt: number;
    userId?: string | null;
    feature: string;
    modelId: string;
    provider?: string;
  }
): Response {
  const body = response.body;
  if (!body) {
    recordAiRequest({
      userId: meta.userId,
      feature: meta.feature,
      modelId: meta.modelId,
      provider: meta.provider,
      outcome: 'empty',
      httpStatus: response.status,
      latencyMs: Date.now() - meta.startedAt,
      errorSummary: 'Streaming response had no body.',
    });
    return response;
  }

  let sawOutput = false;
  let firstTokenMs: number | null = null;
  let recorded = false;
  const decoder = new TextDecoder();

  const finish = (outcome: AiRequestOutcome, errorSummary?: string) => {
    if (recorded) return;
    recorded = true;
    recordAiRequest({
      userId: meta.userId,
      feature: meta.feature,
      modelId: meta.modelId,
      provider: meta.provider,
      outcome,
      httpStatus: response.status,
      latencyMs: Date.now() - meta.startedAt,
      firstTokenMs,
      errorSummary,
    });
  };

  const reader = body.getReader();
  const wrapped = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finish(sawOutput ? 'ok' : 'empty', sawOutput ? '' : 'Stream completed with no model output.');
          controller.close();
          return;
        }
        if (value && value.byteLength > 0) {
          if (!sawOutput) {
            const snippet = decoder.decode(value, { stream: true });
            if (chunkHasModelOutput(snippet)) {
              sawOutput = true;
              firstTokenMs = Date.now() - meta.startedAt;
            }
          }
          controller.enqueue(value);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Stream read error';
        finish(/timed out/i.test(msg) ? 'timeout' : 'error', msg);
        controller.error(err);
      }
    },
    async cancel(reason) {
      if (sawOutput) {
        finish('ok');
      } else {
        recorded = true; // Client aborted before first token; don't penalize model health.
      }
      try {
        await reader.cancel(reason);
      } catch {
        // ignore
      }
    },
  });

  return new Response(wrapped, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

export type ModelHealthStatus = 'healthy' | 'degraded' | 'failing' | 'idle';

export function computeModelHealthStatus(stats: {
  totalRequests: number;
  successRate: number;
}): ModelHealthStatus {
  if (stats.totalRequests === 0) return 'idle';
  if (stats.totalRequests >= 3 && stats.successRate < 50) return 'failing';
  if (stats.totalRequests >= 2 && stats.successRate < 85) return 'degraded';
  return 'healthy';
}
