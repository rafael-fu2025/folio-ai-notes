import { AiConfig } from '@/lib/types';

export interface CompletionResult {
  ok: boolean;
  text?: string;
  notice?: string;
}

export async function requestOpenAICompatible(
  config: AiConfig,
  userPrompt: string,
  contextText: string
): Promise<CompletionResult> {
  if (config.provider === 'builtin' || !config.endpointUrl.trim()) {
    return { ok: false };
  }

  const endpoint = config.endpointUrl.trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: config.model || 'gpt-4o-mini',
        temperature: Number.isFinite(config.temperature) ? config.temperature : 0.3,
        messages: [
          {
            role: 'system',
            content: `${config.systemPrompt}\nStyle: ${config.tone}. Cite sources inline with [1], [2] when context is provided.`,
          },
          {
            role: 'user',
            content: `Context:\n${contextText.slice(0, 10000)}\n\nRequest:\n${userPrompt}`,
          },
        ],
      }),
    });

    clearTimeout(timeout);

    if (!response.ok) {
      return {
        ok: false,
        notice: `Endpoint returned HTTP ${response.status}. Fell back to built-in engine.`,
      };
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) {
      return {
        ok: false,
        notice: 'Endpoint returned an empty response. Fell back to built-in engine.',
      };
    }
    return { ok: true, text: content };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return {
      ok: false,
      notice: `Could not reach ${endpoint} (${msg}). Fell back to built-in engine.`,
    };
  }
}
