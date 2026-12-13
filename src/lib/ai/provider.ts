import { AiConfig } from '@/lib/types';

export interface CompletionResult {
  ok: boolean;
  text?: string;
  error?: string;
  status?: number;
}

export function deriveChatCompletionsUrls(endpointUrl: string): string[] {
  const clean = endpointUrl.trim().replace(/\/+$/, '');
  if (!clean) return [];

  if (
    clean.endsWith('/chat/completions') ||
    clean.endsWith('/api/chat') ||
    clean.endsWith('/responses')
  ) {
    return [clean];
  }

  if (clean.endsWith('/models')) {
    return [`${clean.slice(0, -'/models'.length)}/chat/completions`];
  }

  if (clean.endsWith('/api/tags')) {
    return [`${clean.slice(0, -'/api/tags'.length)}/v1/chat/completions`];
  }

  // Standard OpenAI-compatible base URLs ending in /v1, /v2, /v4, /openai, etc.
  if (/\/v\d+$/i.test(clean) || clean.endsWith('/openai')) {
    return [`${clean}/chat/completions`];
  }

  let hasPath = false;
  try {
    const parsed = new URL(clean);
    hasPath = parsed.pathname !== '' && parsed.pathname !== '/';
  } catch {
    hasPath = false;
  }

  if (hasPath) {
    return Array.from(new Set([`${clean}/chat/completions`, `${clean}/v1/chat/completions`]));
  }

  return Array.from(new Set([`${clean}/v1/chat/completions`, `${clean}/chat/completions`]));
}

export async function requestOpenAICompatible(
  config: AiConfig,
  userPrompt: string,
  contextText: string,
  systemOverride?: string
): Promise<CompletionResult> {
  const endpoint = (config?.endpointUrl || '').trim();
  const candidates = deriveChatCompletionsUrls(endpoint);
  if (candidates.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'No AI endpoint URL configured. Open Settings -> AI & Endpoints to set a custom HTTPS or local Ollama/LM Studio URL.',
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey?.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const systemContent =
    systemOverride ||
    `${config.systemPrompt || 'You are Folio, a grounded note-taking assistant.'}\nStyle: ${config.tone || 'concise'}. Cite sources inline with [1], [2] when context is provided.`;

  const payload = JSON.stringify({
    model: config.model?.trim() || 'llama3.2',
    temperature: Number.isFinite(config.temperature) ? config.temperature : 0.3,
    messages: [
      { role: 'system', content: systemContent },
      {
        role: 'user',
        content: contextText
          ? `Context:\n${contextText.slice(0, 16000)}\n\nRequest:\n${userPrompt}`
          : userPrompt,
      },
    ],
  });

  let lastError: CompletionResult = {
    ok: false,
    status: 502,
    error: `Could not reach ${endpoint}. Verify your model server is running or check Settings -> AI & Endpoints.`,
  };

  for (let i = 0; i < candidates.length; i++) {
    const url = candidates[i];
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 45000);

      const response = await fetch(url, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: payload,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        let detail = '';
        try {
          const errBody = await response.text();
          detail = errBody.slice(0, 200);
        } catch {
          // ignore body read errors
        }
        lastError = {
          ok: false,
          status: response.status,
          error: `Endpoint returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
        };
        if ((response.status === 404 || response.status === 405) && i < candidates.length - 1) {
          continue;
        }
        return lastError;
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string }; text?: string }>;
        message?: { content?: string };
      };
      const content =
        data.choices?.[0]?.message?.content?.trim() ||
        data.choices?.[0]?.text?.trim() ||
        data.message?.content?.trim();

      if (!content) {
        return {
          ok: false,
          status: 502,
          error: 'The AI endpoint returned an empty completion.',
        };
      }
      return { ok: true, text: content };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      lastError = {
        ok: false,
        status: 502,
        error: `Could not reach ${url} (${msg}). Verify your model server is running or check Settings -> AI & Endpoints.`,
      };
    }
  }

  return lastError;
}

export function deriveAudioTranscriptionUrl(chatEndpointUrl: string): string | null {
  const clean = chatEndpointUrl.trim().replace(/\/+$/, '');
  if (!clean) return null;
  if (clean.endsWith('/chat/completions')) {
    return `${clean.slice(0, -'/chat/completions'.length)}/audio/transcriptions`;
  }
  if (clean.endsWith('/models')) {
    return `${clean.slice(0, -'/models'.length)}/audio/transcriptions`;
  }
  if (clean.endsWith('/api/tags')) {
    return `${clean.slice(0, -'/api/tags'.length)}/v1/audio/transcriptions`;
  }
  if (/\/v\d+$/i.test(clean) || clean.endsWith('/openai')) {
    return `${clean}/audio/transcriptions`;
  }
  return `${clean}/v1/audio/transcriptions`;
}
