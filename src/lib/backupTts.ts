/**
 * Backup Text-to-Speech (TTS) providers for Study Mode Audio Overviews:
 *   1. Fish Audio (https://fish.audio) — POST https://api.fish.audio/v1/tts
 *   2. ElevenLabs (https://elevenlabs.io) — POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}
 *
 * Used automatically when Gemini TTS is rate-limited, out of quota, unavailable,
 * or not configured. Keys stay encrypted on the server and are never exposed to browsers.
 */

export type TtsProviderId = 'gemini' | 'fish' | 'elevenlabs';

export const DEFAULT_TTS_PROVIDER_ORDER: readonly TtsProviderId[] = [
  'gemini',
  'fish',
  'elevenlabs',
];

export function isTtsProviderId(value: unknown): value is TtsProviderId {
  return value === 'gemini' || value === 'fish' || value === 'elevenlabs';
}

/**
 * Normalize an admin-configured TTS failover order into a deduplicated 3-item
 * array containing all supported providers (`gemini`, `fish`, `elevenlabs`).
 */
export function normalizeTtsProviderOrder(input: unknown): TtsProviderId[] {
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = null;
    }
  }
  const out: TtsProviderId[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isTtsProviderId(item) && !out.includes(item)) {
        out.push(item);
      }
    }
  }
  for (const fallback of DEFAULT_TTS_PROVIDER_ORDER) {
    if (!out.includes(fallback)) out.push(fallback);
  }
  return out;
}

export const FISH_TTS_URL = 'https://api.fish.audio/v1/tts';
export const DEFAULT_FISH_TTS_MODEL = 's1';
export const FISH_TTS_MODELS = [
  's3-pro-free',
  's3-pro',
  's2.1-pro',
  's2-pro',
  'drama-3',
  's1',
  'speech-1.6',
  'speech-1.5',
] as const;

export const FISH_TTS_MODEL_OPTIONS: Array<{
  value: string;
  label: string;
  description: string;
}> = [
  { value: 's3-pro-free', label: 's3-pro-free', description: 'Free tier ($0.00 / 1M bytes)' },
  { value: 's3-pro', label: 's3-pro', description: 'Latest flagship ($15 / 1M bytes)' },
  { value: 's2.1-pro', label: 's2.1-pro', description: 'S2.1 Pro ($15 / 1M bytes)' },
  { value: 's2-pro', label: 's2-pro', description: 'S2 Pro ($15 / 1M bytes)' },
  { value: 'drama-3', label: 'drama-3', description: 'Expressive drama ($50 / 1M bytes)' },
  { value: 's1', label: 's1', description: 'Standard S1 ($15 / 1M bytes)' },
  { value: 'speech-1.6', label: 'speech-1.6', description: 'Legacy Speech 1.6' },
  { value: 'speech-1.5', label: 'speech-1.5', description: 'Legacy Speech 1.5' },
];

export const ELEVENLABS_TTS_BASE_URL = 'https://api.elevenlabs.io/v1/text-to-speech';
export const DEFAULT_ELEVENLABS_MODEL = 'eleven_multilingual_v2';
export const DEFAULT_ELEVENLABS_VOICE_ID = '21m00Tcm4TlvDq8ikWAM'; // Rachel
export const ELEVENLABS_TTS_MODELS = [
  'eleven_multilingual_v2',
  'eleven_flash_v2_5',
  'eleven_turbo_v2_5',
] as const;

const FISH_MODEL_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const REFERENCE_ID_RE = /^[a-z0-9_-]{1,128}$/i;
const ELEVENLABS_ID_RE = /^[a-z0-9_-]{1,100}$/i;

export function normalizeFishTtsModel(input: string | null | undefined): string {
  const trimmed = (input || '').trim();
  if (!trimmed || !FISH_MODEL_RE.test(trimmed)) return DEFAULT_FISH_TTS_MODEL;
  return trimmed;
}

export function normalizeFishReferenceId(input: string | null | undefined): string {
  const trimmed = (input || '').trim();
  if (!trimmed || !REFERENCE_ID_RE.test(trimmed)) return '';
  return trimmed;
}

export function normalizeElevenLabsModel(input: string | null | undefined): string {
  const trimmed = (input || '').trim();
  if (!trimmed || !ELEVENLABS_ID_RE.test(trimmed)) return DEFAULT_ELEVENLABS_MODEL;
  return trimmed;
}

export function normalizeElevenLabsVoiceId(input: string | null | undefined): string {
  const trimmed = (input || '').trim();
  if (!trimmed || !ELEVENLABS_ID_RE.test(trimmed)) return DEFAULT_ELEVENLABS_VOICE_ID;
  return trimmed;
}

export function buildFishTtsRequest(
  text: string,
  referenceId?: string
): { text: string; format: 'mp3'; reference_id?: string } {
  const cleanRef = normalizeFishReferenceId(referenceId);
  return {
    text: text.trim().slice(0, 8000),
    format: 'mp3',
    ...(cleanRef ? { reference_id: cleanRef } : {}),
  };
}

export function buildElevenLabsTtsRequest(
  text: string,
  modelId?: string
): { text: string; model_id: string } {
  return {
    text: text.trim().slice(0, 5000),
    model_id: normalizeElevenLabsModel(modelId),
  };
}

export type BackupTtsResult =
  | { ok: true; audio: Buffer; mimeType: string; status: number }
  | { ok: false; status: number; timeout?: boolean; empty?: boolean; message: string };

async function extractErrorText(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return '';
    try {
      const parsed = JSON.parse(text) as {
        message?: string;
        detail?: string | { message?: string };
        error?: string | { message?: string };
      };
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim().slice(0, 240);
      }
      if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
        return parsed.detail.trim().slice(0, 240);
      }
      if (parsed.detail && typeof parsed.detail === 'object' && typeof parsed.detail.message === 'string') {
        return parsed.detail.message.trim().slice(0, 240);
      }
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim().slice(0, 240);
      }
      if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
        return parsed.error.message.trim().slice(0, 240);
      }
    } catch {
      // plain text error body
    }
    return text.replace(/\s+/g, ' ').trim().slice(0, 240);
  } catch {
    return '';
  }
}

export async function synthesizeWithFishAudio(opts: {
  apiKey: string;
  text: string;
  model?: string;
  referenceId?: string;
  timeoutMs?: number;
  endpointUrl?: string;
}): Promise<BackupTtsResult> {
  const model = normalizeFishTtsModel(opts.model);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
  try {
    const res = await fetch(opts.endpointUrl || FISH_TTS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.apiKey.trim()}`,
        'content-type': 'application/json',
        model,
      },
      body: JSON.stringify(buildFishTtsRequest(opts.text, opts.referenceId)),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await extractErrorText(res);
      return {
        ok: false,
        status: res.status,
        message: detail || `Fish Audio TTS failed (HTTP ${res.status}).`,
      };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) {
      return {
        ok: false,
        status: res.status,
        empty: true,
        message: 'Fish Audio returned empty audio.',
      };
    }
    const ct = (res.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
    return {
      ok: true,
      audio: buf,
      mimeType: ct.startsWith('audio/') ? ct : 'audio/mpeg',
      status: res.status,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, status: 504, timeout: true, message: 'Fish Audio TTS request timed out.' };
    }
    return {
      ok: false,
      status: 502,
      message: err instanceof Error ? err.message : 'Could not reach Fish Audio TTS.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function synthesizeWithElevenLabs(opts: {
  apiKey: string;
  text: string;
  voiceId?: string;
  modelId?: string;
  timeoutMs?: number;
  baseUrl?: string;
}): Promise<BackupTtsResult> {
  const voiceId = normalizeElevenLabsVoiceId(opts.voiceId);
  const modelId = normalizeElevenLabsModel(opts.modelId);
  const base = (opts.baseUrl || ELEVENLABS_TTS_BASE_URL).replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
  try {
    const res = await fetch(
      `${base}/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': opts.apiKey.trim(),
          'content-type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify(buildElevenLabsTtsRequest(opts.text, modelId)),
        signal: controller.signal,
      }
    );
    if (!res.ok) {
      const detail = await extractErrorText(res);
      return {
        ok: false,
        status: res.status,
        message: detail || `ElevenLabs TTS failed (HTTP ${res.status}).`,
      };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) {
      return {
        ok: false,
        status: res.status,
        empty: true,
        message: 'ElevenLabs returned empty audio.',
      };
    }
    const ct = (res.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
    return {
      ok: true,
      audio: buf,
      mimeType: ct.startsWith('audio/') ? ct : 'audio/mpeg',
      status: res.status,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, status: 504, timeout: true, message: 'ElevenLabs TTS request timed out.' };
    }
    return {
      ok: false,
      status: 502,
      message: err instanceof Error ? err.message : 'Could not reach ElevenLabs TTS.',
    };
  } finally {
    clearTimeout(timer);
  }
}
