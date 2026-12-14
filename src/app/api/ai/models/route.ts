import { requireAdminUser } from '@/lib/auth';
import { NextResponse } from 'next/server';
import { AiConfig } from '@/lib/types';
import { getCandidateApiKeys, isKeyFailoverError } from '@/lib/ai/provider';

function deriveModelsUrls(endpointUrl: string): string[] {
  const clean = endpointUrl.trim().replace(/\/+$/, '');
  if (!clean) return [];

  const urls: string[] = [];

  if (clean.endsWith('/chat/completions')) {
    const base = clean.slice(0, -'/chat/completions'.length);
    urls.push(`${base}/models`);
    if (base.endsWith('/v1')) {
      urls.push(`${base.slice(0, -'/v1'.length)}/api/tags`);
    }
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
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json({ ok: false, error: 'Admin access required.' }, { status: 403 });
    }
    const { aiConfig } = (await req.json()) as { aiConfig: AiConfig };
    const candidates = deriveModelsUrls(aiConfig?.endpointUrl || '');
    if (candidates.length === 0) {
      return NextResponse.json(
        { ok: false, models: [], message: 'Enter an endpoint URL first.' },
        { status: 400 }
      );
    }

    const apiKeys = getCandidateApiKeys(aiConfig);
    let lastError = 'No models endpoint responded.';

    for (const url of candidates) {
      for (let k = 0; k < apiKeys.length; k++) {
        const key = apiKeys[k];
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (key) {
          headers.Authorization = `Bearer ${key}`;
        }
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 12000);
          const res = await fetch(url, {
            method: 'GET',
            headers,
            signal: controller.signal,
          });
          clearTimeout(timeout);

          if (!res.ok) {
            lastError = `${url} returned HTTP ${res.status}`;
            if (isKeyFailoverError(res.status) && k < apiKeys.length - 1) continue;
            break;
          }

          const data = await res.json();
          const models = extractModelIds(data);
          if (models.length > 0) {
            return NextResponse.json({
              ok: true,
              models,
              source: url,
              message: `Found ${models.length} model${models.length === 1 ? '' : 's'}`,
            });
          }
          lastError = `Connected to ${url}, but no models were listed.`;
          break;
        } catch (err) {
          lastError = err instanceof Error ? err.message : 'Network error';
          break;
        }
      }
    }

    return NextResponse.json(
      { ok: false, models: [], message: `Could not fetch models (${lastError}).` },
      { status: 502 }
    );
  } catch {
    return NextResponse.json(
      { ok: false, models: [], message: 'Invalid request payload.' },
      { status: 400 }
    );
  }
}
