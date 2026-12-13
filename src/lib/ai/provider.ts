import { AiConfig } from '@/lib/types';

export interface CompletionResult {
  ok: boolean;
  text?: string;
  error?: string;
  status?: number;
}

export async function requestOpenAICompatible(
  config: AiConfig,
  userPrompt: string,
  contextText: string,
  systemOverride?: string
): Promise<CompletionResult> {
  const endpoint = (config?.endpointUrl || '').trim();
  if (!endpoint) {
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

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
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
      }),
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
      return {
        ok: false,
        status: response.status,
        error: `Endpoint returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
      };
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim();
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
    return {
      ok: false,
      status: 502,
      error: `Could not reach ${endpoint} (${msg}). Verify your model server is running or check Settings -> AI & Endpoints.`,
    };
  }
}

export function deriveAudioTranscriptionUrl(chatEndpointUrl: string): string | null {
  const trimmed = chatEndpointUrl.trim();
  if (!trimmed) return null;
  if (trimmed.includes('/chat/completions')) {
    return trimmed.replace('/chat/completions', '/audio/transcriptions');
  }
  return `${trimmed.replace(/\/+$/, '')}/audio/transcriptions`;
}
