import { ensureDatabaseReady, getPool } from './db';
import { decryptSecret, encryptSecret } from './crypto';
import { maskKeyHint } from './aiConfigMask';
import { parseVocabulary } from './geminiLive';
import {
  DEFAULT_GEMINI_TTS_MODEL,
  DEFAULT_GEMINI_VOICE,
  normalizeGeminiTtsModel,
  normalizeGeminiVoice,
} from './geminiTts';

export { parseVocabulary };
export { MAX_VOCABULARY_TERMS } from './geminiLive';

export const DEFAULT_GEMINI_TRANSCRIBE_MODEL = 'gemini-transcribe-live-1';
const GEMINI_MODEL_RE = /^gemini-[a-z0-9.-]+$/i;
export const MAX_VOCABULARY_CHARS = 20_000;
export const MAX_GEMINI_KEYS = 20;

export interface TranscriptionConfig {
  /** Primary Gemini API key (empty when not configured). */
  geminiApiKey: string;
  /** Additional backup Gemini API keys tried in order when the primary is rate-limited/denied. */
  geminiApiKeys: string[];
  geminiModel: string;
  /** Gemini TTS model used for Study Mode audio overviews. */
  geminiTtsModel: string;
  /** Gemini prebuilt voice name used for Study Mode audio overviews. */
  geminiVoice: string;
  vocabulary: string;
}

export interface TranscriptionConfigInput {
  geminiApiKey?: string;
  clearGeminiApiKey?: boolean;
  geminiApiKeys?: string[];
  clearGeminiApiKeys?: boolean;
  geminiModel?: string;
  geminiTtsModel?: string;
  geminiVoice?: string;
  vocabulary?: string;
}

export interface MaskedTranscriptionConfig {
  configured: boolean;
  hasGeminiApiKey: boolean;
  geminiApiKeyHint: string | null;
  backupKeyCount: number;
  keyCount: number;
  geminiModel: string;
  geminiTtsModel: string;
  geminiVoice: string;
  vocabulary: string;
}

export function normalizeGeminiModel(input: string | null | undefined): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return DEFAULT_GEMINI_TRANSCRIBE_MODEL;
  if (trimmed.length > 100 || !GEMINI_MODEL_RE.test(trimmed)) {
    return DEFAULT_GEMINI_TRANSCRIBE_MODEL;
  }
  return trimmed;
}

export function cleanGeminiKeys(keys: string[] | undefined, primary?: string): string[] {
  if (!Array.isArray(keys)) return [];
  const primaryTrimmed = (primary || '').trim();
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of keys) {
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (!key || key === primaryTrimmed) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= MAX_GEMINI_KEYS) break;
  }
  return out;
}

/**
 * Ordered list of candidate Gemini API keys (primary first, then backups).
 * Empty strings are filtered out; returns [] when transcription is not configured.
 */
export function getGeminiApiKeys(config: Pick<TranscriptionConfig, 'geminiApiKey' | 'geminiApiKeys'>): string[] {
  const keys: string[] = [];
  const primary = (config.geminiApiKey || '').trim();
  if (primary) keys.push(primary);
  for (const raw of config.geminiApiKeys || []) {
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

export function maskTranscriptionConfig(config: TranscriptionConfig): MaskedTranscriptionConfig {
  const keys = getGeminiApiKeys(config);
  return {
    configured: keys.length > 0,
    hasGeminiApiKey: keys.length > 0,
    geminiApiKeyHint: maskKeyHint(keys[0] || ''),
    backupKeyCount: Math.max(0, keys.length - 1),
    keyCount: keys.length,
    geminiModel: config.geminiModel || DEFAULT_GEMINI_TRANSCRIBE_MODEL,
    geminiTtsModel: normalizeGeminiTtsModel(config.geminiTtsModel),
    geminiVoice: normalizeGeminiVoice(config.geminiVoice),
    vocabulary: config.vocabulary || '',
  };
}

/**
 * Merge incoming settings with stored secrets:
 * - blank/omitted geminiApiKey keeps the stored primary key (clearGeminiApiKey empties it)
 * - non-empty geminiApiKeys replaces the stored backup list (clearGeminiApiKeys empties it)
 * - blank model/vocabulary keep existing values
 */
export function mergeTranscriptionConfig(
  input: TranscriptionConfigInput,
  existing: TranscriptionConfig
): TranscriptionConfig {
  let geminiApiKey = existing.geminiApiKey || '';
  if (input.clearGeminiApiKey) {
    geminiApiKey = '';
  } else if (typeof input.geminiApiKey === 'string' && input.geminiApiKey.trim() !== '') {
    geminiApiKey = input.geminiApiKey.trim();
  }

  let geminiApiKeys = existing.geminiApiKeys ? [...existing.geminiApiKeys] : [];
  if (input.clearGeminiApiKeys) {
    geminiApiKeys = [];
  } else if (Array.isArray(input.geminiApiKeys)) {
    const cleaned = cleanGeminiKeys(input.geminiApiKeys, geminiApiKey);
    // A non-empty list replaces the stored backups; an empty list keeps them
    // (use clearGeminiApiKeys to explicitly remove all backup keys).
    if (cleaned.length > 0) geminiApiKeys = cleaned;
  }
  geminiApiKeys = cleanGeminiKeys(geminiApiKeys, geminiApiKey);

  const geminiModel =
    typeof input.geminiModel === 'string' && input.geminiModel.trim()
      ? normalizeGeminiModel(input.geminiModel)
      : normalizeGeminiModel(existing.geminiModel);

  const geminiTtsModel =
    typeof input.geminiTtsModel === 'string' && input.geminiTtsModel.trim()
      ? normalizeGeminiTtsModel(input.geminiTtsModel)
      : normalizeGeminiTtsModel(existing.geminiTtsModel);
  const geminiVoice =
    typeof input.geminiVoice === 'string' && input.geminiVoice.trim()
      ? normalizeGeminiVoice(input.geminiVoice)
      : normalizeGeminiVoice(existing.geminiVoice);

  const vocabulary =
    typeof input.vocabulary === 'string' ? input.vocabulary.slice(0, MAX_VOCABULARY_CHARS) : existing.vocabulary;

  return { geminiApiKey, geminiApiKeys, geminiModel, geminiTtsModel, geminiVoice, vocabulary };
}

export async function getTranscriptionConfig(): Promise<TranscriptionConfig> {
  await ensureDatabaseReady();
  const res = await getPool().query<{
    gemini_api_key_enc: string | null;
    gemini_api_keys_enc: string | null;
    gemini_model: string | null;
    gemini_tts_model: string | null;
    gemini_voice: string | null;
    vocabulary: string | null;
  }>(
    `SELECT gemini_api_key_enc, gemini_api_keys_enc, gemini_model, gemini_tts_model, gemini_voice, vocabulary
     FROM system_transcription_settings WHERE id = 1`
  );
  const row = res.rows[0];
  if (!row) {
    return {
      geminiApiKey: '',
      geminiApiKeys: [],
      geminiModel: DEFAULT_GEMINI_TRANSCRIBE_MODEL,
      geminiTtsModel: DEFAULT_GEMINI_TTS_MODEL,
      geminiVoice: DEFAULT_GEMINI_VOICE,
      vocabulary: '',
    };
  }
  const primary = decryptSecret(row.gemini_api_key_enc).trim();
  let backups: string[] = [];
  const backupsPlain = decryptSecret(row.gemini_api_keys_enc);
  if (backupsPlain) {
    try {
      const parsed = JSON.parse(backupsPlain);
      if (Array.isArray(parsed)) {
        backups = parsed.filter((k): k is string => typeof k === 'string');
      }
    } catch {
      // ignore malformed backup key payload
    }
  }
  return {
    geminiApiKey: primary,
    geminiApiKeys: cleanGeminiKeys(backups, primary),
    geminiModel: normalizeGeminiModel(row.gemini_model),
    geminiTtsModel: normalizeGeminiTtsModel(row.gemini_tts_model),
    geminiVoice: normalizeGeminiVoice(row.gemini_voice),
    vocabulary: row.vocabulary || '',
  };
}

export async function saveTranscriptionConfig(input: TranscriptionConfigInput): Promise<TranscriptionConfig> {
  await ensureDatabaseReady();
  const existing = await getTranscriptionConfig();
  const merged = mergeTranscriptionConfig(input, existing);
  const keyEncrypted = merged.geminiApiKey ? encryptSecret(merged.geminiApiKey) : null;
  const backupKeysEncrypted =
    merged.geminiApiKeys.length > 0 ? encryptSecret(JSON.stringify(merged.geminiApiKeys)) : null;

  await getPool().query(
    `INSERT INTO system_transcription_settings
       (id, gemini_api_key_enc, gemini_api_keys_enc, gemini_model, gemini_tts_model, gemini_voice, vocabulary, updated_at)
     VALUES (1, $1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (id) DO UPDATE SET
       gemini_api_key_enc = EXCLUDED.gemini_api_key_enc,
       gemini_api_keys_enc = EXCLUDED.gemini_api_keys_enc,
       gemini_model = EXCLUDED.gemini_model,
       gemini_tts_model = EXCLUDED.gemini_tts_model,
       gemini_voice = EXCLUDED.gemini_voice,
       vocabulary = EXCLUDED.vocabulary,
       updated_at = now()`,
    [
      keyEncrypted,
      backupKeysEncrypted,
      merged.geminiModel,
      merged.geminiTtsModel,
      merged.geminiVoice,
      merged.vocabulary,
    ]
  );
  return merged;
}
