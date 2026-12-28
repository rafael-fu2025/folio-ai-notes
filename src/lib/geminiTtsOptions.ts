/** Client-safe Gemini TTS model/voice options shared by admin UI and server helpers. */

export const DEFAULT_GEMINI_TTS_MODEL = 'gemini-2.5-flash-preview-tts';
export const DEFAULT_GEMINI_VOICE = 'Kore';

export const GEMINI_TTS_VOICES = [
  'Kore',
  'Puck',
  'Charon',
  'Fenrir',
  'Aoede',
  'Leda',
  'Orus',
  'Zephyr',
] as const;

const GEMINI_MODEL_RE = /^gemini-[a-z0-9.-]+$/i;
const VOICE_RE = /^[A-Za-z0-9_-]{1,40}$/;

export function normalizeGeminiTtsModel(input: string | null | undefined): string {
  const trimmed = String(input ?? '').trim();
  if (!trimmed) return DEFAULT_GEMINI_TTS_MODEL;
  if (trimmed.length > 100 || !GEMINI_MODEL_RE.test(trimmed)) return DEFAULT_GEMINI_TTS_MODEL;
  return trimmed;
}

export function normalizeGeminiVoice(input: string | null | undefined): string {
  const trimmed = String(input ?? '').trim();
  if (!trimmed || !VOICE_RE.test(trimmed)) return DEFAULT_GEMINI_VOICE;
  return trimmed;
}
