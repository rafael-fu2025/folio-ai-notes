import { requireAdminUser } from '@/lib/auth';
import { NextResponse } from 'next/server';
import { getCandidateApiKeys, isKeyFailoverError } from '@/lib/ai/provider';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { mergeAiConfigSecrets, AiConfigMergeInput } from '@/lib/aiConfigMask';
import { AI_CONFIG_MAX_REQUEST_BYTES, apiError, assertSameOrigin, readJson } from '@/lib/api';
import { aiConfigSchema } from '@/lib/validation';
import { safeFetchBuffer, validateAiEndpoint, UnsafeUrlError } from '@/lib/safeFetch';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import { z } from 'zod';

const modelsBodySchema = z
  .object({ aiConfig: aiConfigSchema.optional() })
  .passthrough();

const MAX_MODELS_RESPONSE_BYTES = 2 * 1024 * 1024;
const MODELS_TIMEOUT_MS = 12_000;

function deriveModelsUrls(endpointUrl: string): string[] {
  const clean = (endpointUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return [];

  const urls: string[] = [];

  if (clean.endsWith('/chat/completions')) {
    const base = clean.slice(0, -'/chat/completions'.length);
    urls.push(`${base}/models`);
    if (base.endsWith('/v1')) {
      urls.push(`${base.slice(0, -'/v1'.length)}/api/tags`);
    }
  } else if (clean.endsWith('/responses')) {
    const base = clean.slice(0, -'/responses'.length);
    urls.push(`${base}/models`);
    if (base.endsWith('/v1')) {
      urls.push(`${base.slice(0, -'/v1'.length)}/api/tags`);
    }
  } else if (clean.endsWith('/api/chat')) {
    const base = clean.slice(0, -'/api/chat'.length);
    urls.push(`${base}/v1/models`, `${base}/api/tags`, `${base}/models`);
  } else if (clean.endsWith('/v1')) {
    urls.push(`${clean}/models`);
    urls.push(`${clean.slice(0, -'/v1'.length)}/api/tags`);
  } else if (clean.endsWith('/models')) {
    urls.push(clean);
  } else {
    urls.push(`${clean}/v1/models`, `${clean}/models`, `${clean}/api/tags`);
  }

  return Array.from(new Set(urls));
}

function extractModelIds(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  const ids: string[] = [];

  // OpenAI / OpenRouter / LM Studio / vLLM / Ollama /v1/models
  if (Array.isArray(obj.data)) {
    for (const item of obj.data) {
      if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
        ids.push((item as { id: string }).id.trim());
      }
    }
  }

  // Ollama native /api/tags
  if (Array.isArray(obj.models)) {
    for (const item of obj.models) {
      if (item && typeof item === 'object') {
        const rec = item as { name?: unknown; model?: unknown; id?: unknown };
        const val =
          typeof rec.name === 'string'
            ? rec.name
            : typeof rec.model === 'string'
            ? rec.model
            : typeof rec.id === 'string'
            ? rec.id
            : '';
        if (val.trim()) ids.push(val.trim());
      }
    }
  }

  return Array.from(new Set(ids)).sort((a, b) => a.localeCompare(b));
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    await enforceRateLimitAsync(req, 'ai-models', { max: 30, windowMs: 60_000 });

    const parsedBody = await readJson(req, modelsBodySchema, AI_CONFIG_MAX_REQUEST_BYTES);
    const existing = await getAiConfigFromDb();
    const incoming = (parsedBody.aiConfig || parsedBody) as AiConfigMergeInput;
    const merged = mergeAiConfigSecrets(incoming, existing);
    const provider = merged.provider === 'local' ? 'local' : 'custom';

    const endpoint = (merged.endpointUrl || '').trim();
    if (!endpoint || endpoint === 'configured-by-admin') {
      return NextResponse.json(
        { ok: false, models: [], message: 'Enter an endpoint URL first.' },
        { status: 400 }
      );
    }

    try {
      await validateAiEndpoint(endpoint, provider);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        return NextResponse.json(
          { ok: false, models: [], message: 'Endpoint URL is not allowed.' },
          { status: 400 }
        );
      }
      throw err;
    }

    const candidates = deriveModelsUrls(endpoint);
    if (candidates.length === 0) {
      return NextResponse.json(
        { ok: false, models: [], message: 'Enter an endpoint URL first.' },
        { status: 400 }
      );
    }

    const apiKeys = getCandidateApiKeys(merged);
    let lastError = 'No models endpoint responded.';

    for (const url of candidates) {
      urlLoop: for (let k = 0; k < apiKeys.length; k++) {
        const key = apiKeys[k];
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (key) {
          headers.Authorization = `Bearer ${key}`;
        }
        try {
          const res = await safeFetchBuffer(url, {
            method: 'GET',
            headers,
            allowLocal: provider === 'local',
            timeoutMs: MODELS_TIMEOUT_MS,
            maxBytes: MAX_MODELS_RESPONSE_BYTES,
            allowedContentTypes: ['application/json'],
          });

          if (!res.ok) {
            console.error(`[ai/models] ${url} returned HTTP ${res.status}.`);
            lastError = `Endpoint returned HTTP ${res.status}.`;
            const detail = res.text.slice(0, 300);
            if (isKeyFailoverError(res.status, detail) && k < apiKeys.length - 1) {
              continue;
            }
            break urlLoop;
          }

          let data: unknown;
          try {
            data = JSON.parse(res.text);
          } catch {
            lastError = 'Models endpoint returned invalid JSON.';
            break urlLoop;
          }

          const models = extractModelIds(data);
          if (models.length > 0) {
            return NextResponse.json({
              ok: true,
              models,
              source: url,
              message: `Found ${models.length} model${models.length === 1 ? '' : 's'}`,
            });
          }
          lastError = 'Connected, but no models were listed.';
          break urlLoop;
        } catch (err) {
          if (err instanceof UnsafeUrlError) {
            console.error('[ai/models] request blocked:', err.message);
            lastError = 'Endpoint URL is not allowed.';
            break urlLoop;
          }
          console.error(
            '[ai/models] request failed:',
            err instanceof Error ? err.message : 'network error'
          );
          lastError = /timed out/i.test(err instanceof Error ? err.message : '')
            ? 'Request timed out.'
            : 'Could not reach the endpoint.';
          break urlLoop;
        }
      }
    }

    return NextResponse.json(
      { ok: false, models: [], message: `Could not fetch models (${lastError})` },
      { status: 502 }
    );
  } catch (err) {
    return apiError(err);
  }
}
