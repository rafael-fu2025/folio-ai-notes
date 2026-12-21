import { ensureDatabaseReady, getPool } from './db';
import { decryptSecret, encryptSecret } from './crypto';
import { maskKeyHint } from './aiConfigMask';
import { parseVocabulary } from './geminiLive';

export { parseVocabulary };
export { MAX_VOCABULARY_TERMS } from './geminiLive';

export const DEFAULT_GEMINI_TRANSCRIBE_MODEL = 'gemini-transcribe-live-1';
const GEMINI_MODEL_RE = /^gemini-[a-z0-9.-]+$/i;
export const MAX_VOCABULARY_CHARS = 20_000;

export interface TranscriptionConfig {
  geminiApiKey: string;
  geminiModel: string;
  vocabulary: string;
}

export interface TranscriptionConfigInput {
  geminiApiKey?: string;
  clearGeminiApiKey?: boolean;
  geminiModel?: string;
  vocabulary?: string;
}

export interface MaskedTranscriptionConfig {
  configured: boolean;
  hasGeminiApiKey: boolean;
  geminiApiKeyHint: string | null;
  geminiModel: string;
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

export function maskTranscriptionConfig(config: TranscriptionConfig): MaskedTranscriptionConfig {
  return {
    configured: Boolean(config.geminiApiKey),
    hasGeminiApiKey: Boolean(config.geminiApiKey),
    geminiApiKeyHint: maskKeyHint(config.geminiApiKey),
    geminiModel: config.geminiModel || DEFAULT_GEMINI_TRANSCRIBE_MODEL,
    vocabulary: config.vocabulary || '',
  };
}

/**
 * Merge incoming settings with stored secrets:
 * - blank/omitted geminiApiKey keeps the stored key (clearGeminiApiKey empties it)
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

  const geminiModel =
    typeof input.geminiModel === 'string' && input.geminiModel.trim()
      ? normalizeGeminiModel(input.geminiModel)
      : normalizeGeminiModel(existing.geminiModel);

  const vocabulary =
    typeof input.vocabulary === 'string' ? input.vocabulary.slice(0, MAX_VOCABULARY_CHARS) : existing.vocabulary;

  return { geminiApiKey, geminiModel, vocabulary };
}

export async function getTranscriptionConfig(): Promise<TranscriptionConfig> {
  await ensureDatabaseReady();
  const res = await getPool().query<{
    gemini_api_key_enc: string | null;
    gemini_model: string | null;
    vocabulary: string | null;
  }>(`SELECT gemini_api_key_enc, gemini_model, vocabulary FROM system_transcription_settings WHERE id = 1`);
  const row = res.rows[0];
  if (!row) {
    return { geminiApiKey: '', geminiModel: DEFAULT_GEMINI_TRANSCRIBE_MODEL, vocabulary: '' };
  }
  return {
    geminiApiKey: decryptSecret(row.gemini_api_key_enc),
    geminiModel: normalizeGeminiModel(row.gemini_model),
    vocabulary: row.vocabulary || '',
  };
}

export async function saveTranscriptionConfig(input: TranscriptionConfigInput): Promise<TranscriptionConfig> {
  await ensureDatabaseReady();
  const existing = await getTranscriptionConfig();
  const merged = mergeTranscriptionConfig(input, existing);
  const keyEncrypted = merged.geminiApiKey ? encryptSecret(merged.geminiApiKey) : null;

  await getPool().query(
    `INSERT INTO system_transcription_settings (id, gemini_api_key_enc, gemini_model, vocabulary, updated_at)
     VALUES (1, $1, $2, $3, now())
     ON CONFLICT (id) DO UPDATE SET
       gemini_api_key_enc = EXCLUDED.gemini_api_key_enc,
       gemini_model = EXCLUDED.gemini_model,
       vocabulary = EXCLUDED.vocabulary,
       updated_at = now()`,
    [keyEncrypted, merged.geminiModel, merged.vocabulary]
  );
  return merged;
}
