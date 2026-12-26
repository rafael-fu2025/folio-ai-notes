/**
 * Pure helpers for the Gemini Live transcription API
 * (model `gemini-transcribe-live-1`, BidiGenerateContent WebSocket).
 *
 * Kept free of browser/DOM dependencies so they can be unit tested.
 */

import { parseGoAwayTimeLeftMs } from './geminiReconnect';

export const MAX_VOCABULARY_TERMS = 1000;

/** Parse the comma/newline separated custom vocabulary into a deduped list. */
export function parseVocabulary(vocabulary: string | null | undefined): string[] {
  const raw = (vocabulary || '').trim();
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]+/)) {
    const term = part.trim();
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= MAX_VOCABULARY_TERMS) break;
  }
  return out;
}

export const GEMINI_LIVE_WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
export const GEMINI_LIVE_WS_KEY_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
export const GEMINI_AUTH_TOKENS_URL =
  'https://generativelanguage.googleapis.com/v1beta/auth_tokens';

/** Ephemeral-token constrained WebSocket URL (token is passed as access_token). */
export function buildGeminiLiveWsUrl(token: string): string {
  return `${GEMINI_LIVE_WS_BASE}?access_token=${encodeURIComponent(token)}`;
}

/** Direct API-key WebSocket URL (server-side / local testing only). */
export function buildGeminiLiveWsKeyUrl(apiKey: string): string {
  return `${GEMINI_LIVE_WS_KEY_BASE}?key=${encodeURIComponent(apiKey)}`;
}

export interface GeminiSetupOptions {
  model: string;
  customVocabulary?: string[];
}

/** First message sent on the socket: BidiGenerateContentSetup. */
export function buildGeminiSetupMessage(opts: GeminiSetupOptions): Record<string, unknown> {
  const model = opts.model.startsWith('models/') ? opts.model : `models/${opts.model}`;
  const inputAudioTranscription: Record<string, unknown> = {};
  const vocab = (opts.customVocabulary || []).map((v) => v.trim()).filter(Boolean);
  if (vocab.length > 0) {
    inputAudioTranscription.customVocabulary = vocab;
  }
  return {
    setup: {
      model,
      inputAudioTranscription,
    },
  };
}

/** Convert Float32 PCM samples (-1..1) into little-endian Int16 PCM. */
export function float32ToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i] ?? 0));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

/** Base64-encode raw bytes (Int16Array / Uint8Array) for the realtimeInput payload. */
export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + chunk)) as unknown as number[]
    );
  }
  return btoa(binary);
}

/** Build a realtimeInput audio frame (16 kHz 16-bit little-endian PCM). */
export function buildGeminiAudioMessage(pcm16kFloat: Float32Array): Record<string, unknown> {
  const int16 = float32ToInt16(pcm16kFloat);
  const data = bytesToBase64(new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength));
  return {
    realtimeInput: {
      audio: {
        data,
        mimeType: 'audio/pcm;rate=16000',
      },
    },
  };
}

export interface GeminiServerEvent {
  setupComplete?: Record<string, unknown>;
  goAway?: { timeLeft?: string };
  voiceActivity?: { type?: string; audioOffset?: string };
  serverContent?: {
    inputTranscription?: { text?: string };
    interimInputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    turnComplete?: boolean;
    generationComplete?: boolean;
    interrupted?: boolean;
  };
}

/**
 * Decode a WebSocket message payload into text.
 * Gemini Live sends JSON in BINARY frames (ArrayBuffer/Blob) as well as text
 * frames depending on the server, so both must be handled.
 */
export async function decodeGeminiWsPayload(data: unknown): Promise<string | null> {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(data));
  }
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    try {
      return await data.text();
    } catch {
      return null;
    }
  }
  return null;
}

export interface ParsedGeminiMessage {
  kind:
    | 'setup_complete'
    | 'interim_transcript'
    | 'final_transcript'
    | 'turn_complete'
    | 'activity_start'
    | 'activity_end'
    | 'go_away'
    | 'error'
    | 'other';
  text?: string;
  error?: string;
  /** Remaining session time reported by `goAway.timeLeft`, in milliseconds. */
  timeLeftMs?: number;
  /**
   * For `final_transcript` frames that also carried end-of-turn markers
   * (Gemini sends `inputTranscription` and `generationComplete` as separate
   * frames, but they can be coalesced into one WebSocket message).
   */
  endOfTurn?: boolean;
}

/**
 * Parse a server message into a small normalized event.
 *
 * Protocol observed on gemini-transcribe-live-1:
 * - serverContent.interimInputTranscription.text — live partial hypothesis
 * - serverContent.inputTranscription.text — finalized segment text
 * - serverContent.generationComplete / turnComplete — end of generation
 * - voiceActivity.type = ACTIVITY_START | ACTIVITY_END — pause boundaries
 */
export function parseGeminiServerMessage(raw: unknown): ParsedGeminiMessage {
  let msg: GeminiServerEvent | null = null;
  if (typeof raw === 'string') {
    try {
      msg = JSON.parse(raw) as GeminiServerEvent;
    } catch {
      return { kind: 'other' };
    }
  } else if (raw && typeof raw === 'object') {
    msg = raw as GeminiServerEvent;
  }
  if (!msg) return { kind: 'other' };

  if (msg.setupComplete) return { kind: 'setup_complete' };
  if (msg.goAway) {
    const goAwayObj = msg.goAway as { timeLeft?: unknown };
    const timeLeftMs = parseGoAwayTimeLeftMs(goAwayObj.timeLeft);
    return timeLeftMs !== undefined ? { kind: 'go_away', timeLeftMs } : { kind: 'go_away' };
  }

  const interim = msg.serverContent?.interimInputTranscription?.text;
  if (typeof interim === 'string' && interim.length > 0) {
    const endOfTurn = Boolean(
      msg.serverContent?.turnComplete || msg.serverContent?.generationComplete
    );
    return { kind: 'interim_transcript', text: interim, ...(endOfTurn ? { endOfTurn } : {}) };
  }
  const finalText = msg.serverContent?.inputTranscription?.text;
  if (typeof finalText === 'string' && finalText.length > 0) {
    const endOfTurn = Boolean(
      msg.serverContent?.turnComplete || msg.serverContent?.generationComplete
    );
    return { kind: 'final_transcript', text: finalText, ...(endOfTurn ? { endOfTurn } : {}) };
  }
  if (msg.serverContent?.turnComplete || msg.serverContent?.generationComplete) {
    return { kind: 'turn_complete' };
  }
  const activity = msg.voiceActivity?.type;
  if (activity === 'ACTIVITY_START') return { kind: 'activity_start' };
  if (activity === 'ACTIVITY_END') return { kind: 'activity_end' };
  const err = (msg as { error?: { message?: string } }).error;
  if (err) {
    return { kind: 'error', error: typeof err.message === 'string' ? err.message : 'Gemini Live error' };
  }
  return { kind: 'other' };
}

/**
 * Merge an incoming transcription fragment into the running turn text.
 * Handles both incremental (delta) and cumulative (full-text) server semantics.
 */
export function mergeTranscriptFragment(current: string, incoming: string): string {
  if (!incoming) return current;
  if (!current) return incoming;
  if (incoming.startsWith(current)) return incoming;
  if (current.endsWith(incoming)) return current;
  return `${current}${incoming}`;
}

/**
 * Decide whether a failed Gemini auth_tokens request should fail over to the
 * next configured API key.
 *
 * Rate limits (429), auth failures (401/403), server errors (5xx), missing
 * model/permission (404) and 400 responses that mention an API key, invalid
 * argument, permission, quota or resource exhaustion are worth retrying with
 * another key/project. Other 4xx responses are request errors and will fail
 * the same way for every key.
 */
export function isGeminiAuthFailoverError(status: number, upstreamMessage?: string | null): boolean {
  if (status === 429 || status === 401 || status === 403 || status === 404) return true;
  if (status >= 500) return true;
  if (status === 400) {
    const msg = (upstreamMessage || '').toLowerCase();
    return (
      msg.includes('api key') ||
      msg.includes('api_key') ||
      msg.includes('invalid') ||
      msg.includes('permission') ||
      msg.includes('quota') ||
      msg.includes('resource_exhausted')
    );
  }
  return false;
}

export interface EphemeralTokenRequest {
  uses?: number;
  expireTime: string;
  newSessionExpireTime?: string;
  model: string;
}

export function buildEphemeralTokenBody(opts: EphemeralTokenRequest): Record<string, unknown> {
  const model = opts.model.startsWith('models/') ? opts.model : `models/${opts.model}`;
  return {
    uses: opts.uses ?? 1,
    expireTime: opts.expireTime,
    ...(opts.newSessionExpireTime ? { newSessionExpireTime: opts.newSessionExpireTime } : {}),
    bidiGenerateContentSetup: { model },
  };
}
