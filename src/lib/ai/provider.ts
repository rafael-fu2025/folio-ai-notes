import { AiConfig } from '@/lib/types';

export interface CompletionResult {
  ok: boolean;
  text?: string;
  error?: string;
  status?: number;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export function getCandidateApiKeys(config?: AiConfig | null): string[] {
  const keys: string[] = [];
  const primary = (config?.apiKey || '').trim();
  if (primary) keys.push(primary);
  if (Array.isArray(config?.apiKeys)) {
    for (const k of config.apiKeys) {
      const clean = typeof k === 'string' ? k.trim() : '';
      if (clean && !keys.includes(clean)) {
        keys.push(clean);
      }
    }
  }
  return keys.length > 0 ? keys : [''];
}

export function isKeyFailoverError(status: number, detail?: string): boolean {
  if (status === 429 || status === 402 || status === 401 || status === 403) {
    return true;
  }
  if (!detail) return false;
  return /quota|rate[ _-]?limit|insufficient_quota|exceeded|billing|credits|too many requests|invalid[_ ]api[_ ]key|resource_exhausted/i.test(
    detail
  );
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

export function deriveEmbeddingsUrls(endpointUrl: string): string[] {
  const clean = endpointUrl.trim().replace(/\/+$/, '');
  if (!clean) return [];

  if (clean.endsWith('/embeddings')) return [clean];
  if (clean.endsWith('/chat/completions')) {
    return [`${clean.slice(0, -'/chat/completions'.length)}/embeddings`];
  }
  if (clean.endsWith('/models')) {
    return [`${clean.slice(0, -'/models'.length)}/embeddings`];
  }
  if (clean.endsWith('/api/tags')) {
    return [`${clean.slice(0, -'/api/tags'.length)}/v1/embeddings`];
  }
  if (/\/v\d+$/i.test(clean) || clean.endsWith('/openai')) {
    return [`${clean}/embeddings`];
  }
  return Array.from(new Set([`${clean}/v1/embeddings`, `${clean}/embeddings`]));
}

function buildMessages(
  config: AiConfig,
  userPrompt: string,
  contextText: string,
  systemOverride?: string,
  history?: ChatTurn[],
  conversationSummary?: string
): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const baseSystem =
    systemOverride ||
    `${config.systemPrompt || 'You are Folio, a grounded note-taking assistant.'}\nStyle: ${config.tone || 'concise'}. Cite sources inline with [1], [2] when context is provided.`;

  const systemContent = conversationSummary?.trim()
    ? `${baseSystem}\n\nEarlier conversation memory (compacted summary of prior turns):\n${conversationSummary.trim().slice(0, 4000)}`
    : baseSystem;

  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: systemContent },
  ];

  if (history && history.length > 0) {
    const trimmedHistory = history.slice(-10);
    for (const turn of trimmedHistory) {
      if (turn.content?.trim()) {
        messages.push({
          role: turn.role,
          content: turn.content.slice(0, 4000),
        });
      }
    }
  }

  const finalUserContent = contextText
    ? `${userPrompt}\n\n---BEGIN NOTE CONTEXT---\n${contextText.slice(0, 24000)}\n---END NOTE CONTEXT---`
    : userPrompt;

  messages.push({
    role: 'user',
    content: finalUserContent,
  });

  return messages;
}

export async function requestOpenAICompatible(
  config: AiConfig,
  userPrompt: string,
  contextText: string,
  systemOverride?: string,
  history?: ChatTurn[],
  conversationSummary?: string
): Promise<CompletionResult> {
  const endpoint = (config?.endpointUrl || '').trim();
  const candidates = deriveChatCompletionsUrls(endpoint);
  if (candidates.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'No AI endpoint URL configured. Open Admin -> AI Configuration to set an endpoint URL.',
    };
  }

  const apiKeys = getCandidateApiKeys(config);
  const payload = JSON.stringify({
    model: config.model?.trim() || 'llama3.2',
    temperature: Number.isFinite(config.temperature) ? config.temperature : 0.3,
    messages: buildMessages(
      config,
      userPrompt,
      contextText,
      systemOverride,
      history,
      conversationSummary
    ),
  });

  let lastError: CompletionResult = {
    ok: false,
    status: 502,
    error: `Could not reach ${endpoint}. Verify your AI server is running or check Settings.`,
  };

  for (let i = 0; i < candidates.length; i++) {
    const url = candidates[i];
    let tryNextUrl = false;

    for (let k = 0; k < apiKeys.length; k++) {
      const key = apiKeys[k];
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (key) {
        headers.Authorization = `Bearer ${key}`;
      }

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
          if (isKeyFailoverError(response.status, detail) && k < apiKeys.length - 1) {
            continue;
          }
          if ((response.status === 404 || response.status === 405) && i < candidates.length - 1) {
            tryNextUrl = true;
            break;
          }
          if (apiKeys.length > 1 && isKeyFailoverError(response.status, detail)) {
            return {
              ...lastError,
              error: `All ${apiKeys.length} configured API keys hit quota/auth limits (last: HTTP ${response.status}${detail ? `: ${detail}` : ''}).`,
            };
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
          error: `Could not reach ${url} (${msg}). Verify your AI server is running or check Settings.`,
        };
        break;
      }
    }

    if (tryNextUrl) continue;
  }

  return lastError;
}

export async function compactChatHistory(
  config: AiConfig,
  existingSummary: string,
  olderTurns: ChatTurn[]
): Promise<string | null> {
  if (olderTurns.length === 0) return existingSummary || null;

  const transcript = olderTurns
    .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content.slice(0, 1500)}`)
    .join('\n\n');

  const prompt = existingSummary?.trim()
    ? `Update the running conversation memory by folding in the newer turns below. Keep key facts, decisions, preferences, and referenced note topics concise (under 220 words).

Existing memory:
${existingSummary.trim()}

Newer turns to fold in:
${transcript}`
    : `Summarize the conversation turns below into a concise memory block (under 220 words) capturing key facts, user goals, decisions, and referenced note topics.

Conversation turns:
${transcript}`;

  const res = await requestOpenAICompatible(
    { ...config, temperature: 0.2 },
    prompt,
    '',
    'You are a concise conversation memory compressor. Output only bullet points or compact prose capturing facts, decisions, and context without preamble.'
  );
  if (res.ok && res.text) {
    return res.text.trim().slice(0, 4000);
  }
  return null;
}

export interface StreamOpenResult {
  ok: boolean;
  response?: Response;
  error?: string;
  status?: number;
}

export async function openOpenAICompatibleStream(
  config: AiConfig,
  userPrompt: string,
  contextText: string,
  systemOverride?: string,
  history?: ChatTurn[],
  conversationSummary?: string
): Promise<StreamOpenResult> {
  const endpoint = (config?.endpointUrl || '').trim();
  const candidates = deriveChatCompletionsUrls(endpoint);
  if (candidates.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'No AI endpoint URL configured. Open Admin -> AI Configuration to connect an endpoint.',
    };
  }

  const apiKeys = getCandidateApiKeys(config);
  const payload = JSON.stringify({
    model: config.model?.trim() || 'llama3.2',
    temperature: Number.isFinite(config.temperature) ? config.temperature : 0.3,
    stream: true,
    messages: buildMessages(
      config,
      userPrompt,
      contextText,
      systemOverride,
      history,
      conversationSummary
    ),
  });

  let lastError: StreamOpenResult = {
    ok: false,
    status: 502,
    error: `Could not reach ${endpoint}.`,
  };

  for (let i = 0; i < candidates.length; i++) {
    const url = candidates[i];
    let tryNextUrl = false;

    for (let k = 0; k < apiKeys.length; k++) {
      const key = apiKeys[k];
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      };
      if (key) {
        headers.Authorization = `Bearer ${key}`;
      }

      try {
        const response = await fetch(url, {
          method: 'POST',
          headers,
          body: payload,
        });

        if (!response.ok) {
          let detail = '';
          try {
            detail = (await response.text()).slice(0, 200);
          } catch {
            // ignore
          }
          lastError = {
            ok: false,
            status: response.status,
            error: `Endpoint returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
          };
          if (isKeyFailoverError(response.status, detail) && k < apiKeys.length - 1) {
            continue;
          }
          if ((response.status === 404 || response.status === 405) && i < candidates.length - 1) {
            tryNextUrl = true;
            break;
          }
          if (apiKeys.length > 1 && isKeyFailoverError(response.status, detail)) {
            return {
              ...lastError,
              error: `All ${apiKeys.length} configured API keys hit quota/auth limits (last: HTTP ${response.status}${detail ? `: ${detail}` : ''}).`,
            };
          }
          return lastError;
        }

        return { ok: true, response };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error';
        lastError = {
          ok: false,
          status: 502,
          error: `Could not reach ${url} (${msg}).`,
        };
        break;
      }
    }

    if (tryNextUrl) continue;
  }

  return lastError;
}

export async function generateEmbedding(
  config: AiConfig,
  input: string
): Promise<number[] | null> {
  const candidates = deriveEmbeddingsUrls(config?.endpointUrl || '');
  if (candidates.length === 0 || !input.trim()) return null;

  const apiKeys = getCandidateApiKeys(config);
  const embedModel =
    process.env.FOLIO_EMBEDDING_MODEL ||
    (config.provider === 'local' ? 'nomic-embed-text' : 'text-embedding-3-small');

  for (const url of candidates) {
    for (let k = 0; k < apiKeys.length; k++) {
      const key = apiKeys[k];
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (key) {
        headers.Authorization = `Bearer ${key}`;
      }
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(url, {
          method: 'POST',
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            model: embedModel,
            input: input.slice(0, 4000),
          }),
        });
        clearTimeout(timeout);
        if (!res.ok) {
          if (isKeyFailoverError(res.status) && k < apiKeys.length - 1) continue;
          break;
        }
        const data = (await res.json()) as {
          data?: Array<{ embedding?: number[] }>;
          embedding?: number[];
        };
        const vec = data.data?.[0]?.embedding || data.embedding;
        if (Array.isArray(vec) && vec.length > 0 && typeof vec[0] === 'number') {
          return vec;
        }
      } catch {
        // Embedding model is optional; fall back to PostgreSQL full-text search
        break;
      }
    }
  }

  return null;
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
