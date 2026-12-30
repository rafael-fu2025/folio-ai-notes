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
import {
  DEFAULT_ELEVENLABS_MODEL,
  DEFAULT_ELEVENLABS_VOICE_ID,
  DEFAULT_FISH_TTS_MODEL,
  DEFAULT_TTS_PROVIDER_ORDER,
  normalizeElevenLabsModel,
  normalizeElevenLabsVoiceId,
  normalizeFishReferenceId,
  normalizeFishTtsModel,
  normalizeTtsProviderOrder,
  type TtsProviderId,
} from './backupTts';
import {
  DEFAULT_KEY_ROTATION_STRATEGY,
  normalizeKeyRotationStrategy,
  type KeyRotationStrategy,
} from './keyRotationOptions';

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
  geminiKeyStrategy?: KeyRotationStrategy;
  geminiModel: string;
  /** Gemini TTS model used for Study Mode audio overviews. */
  geminiTtsModel: string;
  /** Gemini prebuilt voice name used for Study Mode audio overviews. */
  geminiVoice: string;
  /** Optional Fish Audio (fish.audio) backup TTS API keys (primary + backups). */
  fishApiKey?: string;
  fishApiKeys?: string[];
  fishKeyStrategy?: KeyRotationStrategy;
  fishModel?: string;
  fishReferenceId?: string;
  /** Optional ElevenLabs backup TTS API keys (primary + backups). */
  elevenlabsApiKey?: string;
  elevenlabsApiKeys?: string[];
  elevenlabsKeyStrategy?: KeyRotationStrategy;
  elevenlabsVoiceId?: string;
  elevenlabsModelId?: string;
  /** Ordered TTS failover priority (slot 0 = primary default provider). */
  ttsProviderOrder?: TtsProviderId[];
  vocabulary: string;
}

export interface TranscriptionConfigInput {
  geminiApiKey?: string;
  clearGeminiApiKey?: boolean;
  geminiApiKeys?: string[];
  clearGeminiApiKeys?: boolean;
  removeGeminiBackupIndices?: number[];
  geminiKeyStrategy?: KeyRotationStrategy;
  geminiModel?: string;
  geminiTtsModel?: string;
  geminiVoice?: string;
  fishApiKey?: string;
  clearFishApiKey?: boolean;
  fishApiKeys?: string[];
  clearFishApiKeys?: boolean;
  removeFishBackupIndices?: number[];
  fishKeyStrategy?: KeyRotationStrategy;
  fishModel?: string;
  fishReferenceId?: string;
  elevenlabsApiKey?: string;
  clearElevenlabsApiKey?: boolean;
  elevenlabsApiKeys?: string[];
  clearElevenlabsApiKeys?: boolean;
  removeElevenlabsBackupIndices?: number[];
  elevenlabsKeyStrategy?: KeyRotationStrategy;
  elevenlabsVoiceId?: string;
  elevenlabsModelId?: string;
  ttsProviderOrder?: TtsProviderId[];
  vocabulary?: string;
}

export interface MaskedTranscriptionConfig {
  configured: boolean;
  hasGeminiApiKey: boolean;
  geminiApiKeyHint: string | null;
  backupKeyCount: number;
  backupKeyHints: string[];
  keyCount: number;
  geminiKeyStrategy: KeyRotationStrategy;
  geminiModel: string;
  geminiTtsModel: string;
  geminiVoice: string;
  hasFishApiKey: boolean;
  fishApiKeyHint: string | null;
  fishBackupKeyCount: number;
  fishBackupKeyHints: string[];
  fishKeyCount: number;
  fishKeyStrategy: KeyRotationStrategy;
  fishModel: string;
  fishReferenceId: string;
  hasElevenlabsApiKey: boolean;
  elevenlabsApiKeyHint: string | null;
  elevenlabsBackupKeyCount: number;
  elevenlabsBackupKeyHints: string[];
  elevenlabsKeyCount: number;
  elevenlabsKeyStrategy: KeyRotationStrategy;
  elevenlabsVoiceId: string;
  elevenlabsModelId: string;
  ttsProviderOrder: TtsProviderId[];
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

export function getFishApiKeys(config: Pick<TranscriptionConfig, 'fishApiKey' | 'fishApiKeys'>): string[] {
  const keys: string[] = [];
  const primary = (config.fishApiKey || '').trim();
  if (primary) keys.push(primary);
  for (const raw of config.fishApiKeys || []) {
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

export function getElevenLabsApiKeys(
  config: Pick<TranscriptionConfig, 'elevenlabsApiKey' | 'elevenlabsApiKeys'>
): string[] {
  const keys: string[] = [];
  const primary = (config.elevenlabsApiKey || '').trim();
  if (primary) keys.push(primary);
  for (const raw of config.elevenlabsApiKeys || []) {
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

export function maskTranscriptionConfig(config: TranscriptionConfig): MaskedTranscriptionConfig {
  const keys = getGeminiApiKeys(config);
  const fishKeys = getFishApiKeys(config);
  const elevenKeys = getElevenLabsApiKeys(config);
  const geminiBackups = cleanGeminiKeys(config.geminiApiKeys, config.geminiApiKey);
  const fishBackups = cleanGeminiKeys(config.fishApiKeys, config.fishApiKey);
  const elevenBackups = cleanGeminiKeys(config.elevenlabsApiKeys, config.elevenlabsApiKey);
  return {
    configured: keys.length > 0,
    hasGeminiApiKey: keys.length > 0,
    geminiApiKeyHint: maskKeyHint(keys[0] || ''),
    backupKeyCount: Math.max(0, keys.length - 1),
    backupKeyHints: geminiBackups.map((k) => maskKeyHint(k) || '••••'),
    keyCount: keys.length,
    geminiKeyStrategy: normalizeKeyRotationStrategy(config.geminiKeyStrategy),
    geminiModel: config.geminiModel || DEFAULT_GEMINI_TRANSCRIBE_MODEL,
    geminiTtsModel: normalizeGeminiTtsModel(config.geminiTtsModel),
    geminiVoice: normalizeGeminiVoice(config.geminiVoice),
    hasFishApiKey: fishKeys.length > 0,
    fishApiKeyHint: maskKeyHint(fishKeys[0] || ''),
    fishBackupKeyCount: Math.max(0, fishKeys.length - 1),
    fishBackupKeyHints: fishBackups.map((k) => maskKeyHint(k) || '••••'),
    fishKeyCount: fishKeys.length,
    fishKeyStrategy: normalizeKeyRotationStrategy(config.fishKeyStrategy),
    fishModel: normalizeFishTtsModel(config.fishModel),
    fishReferenceId: normalizeFishReferenceId(config.fishReferenceId),
    hasElevenlabsApiKey: elevenKeys.length > 0,
    elevenlabsApiKeyHint: maskKeyHint(elevenKeys[0] || ''),
    elevenlabsBackupKeyCount: Math.max(0, elevenKeys.length - 1),
    elevenlabsBackupKeyHints: elevenBackups.map((k) => maskKeyHint(k) || '••••'),
    elevenlabsKeyCount: elevenKeys.length,
    elevenlabsKeyStrategy: normalizeKeyRotationStrategy(config.elevenlabsKeyStrategy),
    elevenlabsVoiceId: normalizeElevenLabsVoiceId(config.elevenlabsVoiceId),
    elevenlabsModelId: normalizeElevenLabsModel(config.elevenlabsModelId),
    ttsProviderOrder: normalizeTtsProviderOrder(config.ttsProviderOrder),
    vocabulary: config.vocabulary || '',
  };
}

function mergeBackupKeyList(
  existing: string[] | undefined,
  incoming: string[] | undefined,
  primary: string,
  clear?: boolean,
  removeIndices?: number[]
): string[] {
  let result = existing ? [...existing] : [];
  if (clear) {
    result = [];
  } else if (Array.isArray(removeIndices) && removeIndices.length > 0) {
    const toRemove = new Set(removeIndices.filter((n) => Number.isInteger(n) && n >= 0));
    result = result.filter((_, idx) => !toRemove.has(idx));
  }
  if (Array.isArray(incoming)) {
    const cleanedIncoming = cleanGeminiKeys(incoming, primary);
    if (cleanedIncoming.length > 0) {
      result = cleanGeminiKeys([...result, ...cleanedIncoming], primary);
    }
  }
  return cleanGeminiKeys(result, primary);
}

/**
 * Merge incoming settings with stored secrets:
 * - blank/omitted primary key keeps the stored primary key (clear* empties it)
 * - non-empty backup key list appends to stored backups (deduped); clear* empties
 *   stored backups first (and replaces them if new keys are also provided);
 *   remove*BackupIndices drops specific stored backups by index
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

  const geminiApiKeys = mergeBackupKeyList(
    existing.geminiApiKeys,
    input.geminiApiKeys,
    geminiApiKey,
    input.clearGeminiApiKeys,
    input.removeGeminiBackupIndices
  );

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

  let fishApiKey = (existing.fishApiKey || '').trim();
  if (input.clearFishApiKey) {
    fishApiKey = '';
  } else if (typeof input.fishApiKey === 'string' && input.fishApiKey.trim() !== '') {
    fishApiKey = input.fishApiKey.trim();
  }
  const fishApiKeys = mergeBackupKeyList(
    existing.fishApiKeys,
    input.fishApiKeys,
    fishApiKey,
    input.clearFishApiKeys,
    input.removeFishBackupIndices
  );

  const fishModel =
    typeof input.fishModel === 'string' && input.fishModel.trim()
      ? normalizeFishTtsModel(input.fishModel)
      : normalizeFishTtsModel(existing.fishModel);
  const fishReferenceId =
    typeof input.fishReferenceId === 'string'
      ? normalizeFishReferenceId(input.fishReferenceId)
      : normalizeFishReferenceId(existing.fishReferenceId);

  let elevenlabsApiKey = (existing.elevenlabsApiKey || '').trim();
  if (input.clearElevenlabsApiKey) {
    elevenlabsApiKey = '';
  } else if (typeof input.elevenlabsApiKey === 'string' && input.elevenlabsApiKey.trim() !== '') {
    elevenlabsApiKey = input.elevenlabsApiKey.trim();
  }
  const elevenlabsApiKeys = mergeBackupKeyList(
    existing.elevenlabsApiKeys,
    input.elevenlabsApiKeys,
    elevenlabsApiKey,
    input.clearElevenlabsApiKeys,
    input.removeElevenlabsBackupIndices
  );

  const elevenlabsVoiceId =
    typeof input.elevenlabsVoiceId === 'string' && input.elevenlabsVoiceId.trim()
      ? normalizeElevenLabsVoiceId(input.elevenlabsVoiceId)
      : normalizeElevenLabsVoiceId(existing.elevenlabsVoiceId);
  const elevenlabsModelId =
    typeof input.elevenlabsModelId === 'string' && input.elevenlabsModelId.trim()
      ? normalizeElevenLabsModel(input.elevenlabsModelId)
      : normalizeElevenLabsModel(existing.elevenlabsModelId);

  const ttsProviderOrder =
    Array.isArray(input.ttsProviderOrder) && input.ttsProviderOrder.length > 0
      ? normalizeTtsProviderOrder(input.ttsProviderOrder)
      : normalizeTtsProviderOrder(existing.ttsProviderOrder);

  const geminiKeyStrategy =
    input.geminiKeyStrategy !== undefined
      ? normalizeKeyRotationStrategy(input.geminiKeyStrategy)
      : normalizeKeyRotationStrategy(existing.geminiKeyStrategy);
  const fishKeyStrategy =
    input.fishKeyStrategy !== undefined
      ? normalizeKeyRotationStrategy(input.fishKeyStrategy)
      : normalizeKeyRotationStrategy(existing.fishKeyStrategy);
  const elevenlabsKeyStrategy =
    input.elevenlabsKeyStrategy !== undefined
      ? normalizeKeyRotationStrategy(input.elevenlabsKeyStrategy)
      : normalizeKeyRotationStrategy(existing.elevenlabsKeyStrategy);

  const vocabulary =
    typeof input.vocabulary === 'string' ? input.vocabulary.slice(0, MAX_VOCABULARY_CHARS) : existing.vocabulary;

  return {
    geminiApiKey,
    geminiApiKeys,
    geminiKeyStrategy,
    geminiModel,
    geminiTtsModel,
    geminiVoice,
    fishApiKey,
    fishApiKeys,
    fishKeyStrategy,
    fishModel,
    fishReferenceId,
    elevenlabsApiKey,
    elevenlabsApiKeys,
    elevenlabsKeyStrategy,
    elevenlabsVoiceId,
    elevenlabsModelId,
    ttsProviderOrder,
    vocabulary,
  };
}

function decryptBackupKeyArray(enc: string | null | undefined, primary: string): string[] {
  const plain = decryptSecret(enc);
  if (!plain) return [];
  try {
    const parsed = JSON.parse(plain);
    if (Array.isArray(parsed)) {
      return cleanGeminiKeys(
        parsed.filter((k): k is string => typeof k === 'string'),
        primary
      );
    }
  } catch {
    // ignore malformed backup key payload
  }
  return [];
}

export async function getTranscriptionConfig(): Promise<TranscriptionConfig> {
  await ensureDatabaseReady();
  const res = await getPool().query<{
    gemini_api_key_enc: string | null;
    gemini_api_keys_enc: string | null;
    gemini_key_strategy: string | null;
    gemini_model: string | null;
    gemini_tts_model: string | null;
    gemini_voice: string | null;
    fish_api_key_enc: string | null;
    fish_api_keys_enc: string | null;
    fish_key_strategy: string | null;
    fish_model: string | null;
    fish_reference_id: string | null;
    elevenlabs_api_key_enc: string | null;
    elevenlabs_api_keys_enc: string | null;
    elevenlabs_key_strategy: string | null;
    elevenlabs_voice_id: string | null;
    elevenlabs_model_id: string | null;
    tts_provider_order: unknown;
    vocabulary: string | null;
  }>(
    `SELECT gemini_api_key_enc, gemini_api_keys_enc, gemini_key_strategy, gemini_model, gemini_tts_model, gemini_voice,
            fish_api_key_enc, fish_api_keys_enc, fish_key_strategy, fish_model, fish_reference_id,
            elevenlabs_api_key_enc, elevenlabs_api_keys_enc, elevenlabs_key_strategy, elevenlabs_voice_id, elevenlabs_model_id,
            tts_provider_order, vocabulary
     FROM system_transcription_settings WHERE id = 1`
  );
  const row = res.rows[0];
  if (!row) {
    return {
      geminiApiKey: '',
      geminiApiKeys: [],
      geminiKeyStrategy: DEFAULT_KEY_ROTATION_STRATEGY,
      geminiModel: DEFAULT_GEMINI_TRANSCRIBE_MODEL,
      geminiTtsModel: DEFAULT_GEMINI_TTS_MODEL,
      geminiVoice: DEFAULT_GEMINI_VOICE,
      fishApiKey: '',
      fishApiKeys: [],
      fishKeyStrategy: DEFAULT_KEY_ROTATION_STRATEGY,
      fishModel: DEFAULT_FISH_TTS_MODEL,
      fishReferenceId: '',
      elevenlabsApiKey: '',
      elevenlabsApiKeys: [],
      elevenlabsKeyStrategy: DEFAULT_KEY_ROTATION_STRATEGY,
      elevenlabsVoiceId: DEFAULT_ELEVENLABS_VOICE_ID,
      elevenlabsModelId: DEFAULT_ELEVENLABS_MODEL,
      ttsProviderOrder: [...DEFAULT_TTS_PROVIDER_ORDER],
      vocabulary: '',
    };
  }
  const primary = decryptSecret(row.gemini_api_key_enc).trim();
  const fishPrimary = decryptSecret(row.fish_api_key_enc).trim();
  const elevenPrimary = decryptSecret(row.elevenlabs_api_key_enc).trim();
  return {
    geminiApiKey: primary,
    geminiApiKeys: decryptBackupKeyArray(row.gemini_api_keys_enc, primary),
    geminiKeyStrategy: normalizeKeyRotationStrategy(row.gemini_key_strategy),
    geminiModel: normalizeGeminiModel(row.gemini_model),
    geminiTtsModel: normalizeGeminiTtsModel(row.gemini_tts_model),
    geminiVoice: normalizeGeminiVoice(row.gemini_voice),
    fishApiKey: fishPrimary,
    fishApiKeys: decryptBackupKeyArray(row.fish_api_keys_enc, fishPrimary),
    fishKeyStrategy: normalizeKeyRotationStrategy(row.fish_key_strategy),
    fishModel: normalizeFishTtsModel(row.fish_model),
    fishReferenceId: normalizeFishReferenceId(row.fish_reference_id),
    elevenlabsApiKey: elevenPrimary,
    elevenlabsApiKeys: decryptBackupKeyArray(row.elevenlabs_api_keys_enc, elevenPrimary),
    elevenlabsKeyStrategy: normalizeKeyRotationStrategy(row.elevenlabs_key_strategy),
    elevenlabsVoiceId: normalizeElevenLabsVoiceId(row.elevenlabs_voice_id),
    elevenlabsModelId: normalizeElevenLabsModel(row.elevenlabs_model_id),
    ttsProviderOrder: normalizeTtsProviderOrder(row.tts_provider_order),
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
  const fishKeyEncrypted = merged.fishApiKey ? encryptSecret(merged.fishApiKey) : null;
  const fishBackupKeysEncrypted =
    (merged.fishApiKeys?.length ?? 0) > 0 ? encryptSecret(JSON.stringify(merged.fishApiKeys)) : null;
  const elevenlabsKeyEncrypted = merged.elevenlabsApiKey ? encryptSecret(merged.elevenlabsApiKey) : null;
  const elevenlabsBackupKeysEncrypted =
    (merged.elevenlabsApiKeys?.length ?? 0) > 0
      ? encryptSecret(JSON.stringify(merged.elevenlabsApiKeys))
      : null;
  const providerOrder = normalizeTtsProviderOrder(merged.ttsProviderOrder);
  const geminiKeyStrategy = normalizeKeyRotationStrategy(merged.geminiKeyStrategy);
  const fishKeyStrategy = normalizeKeyRotationStrategy(merged.fishKeyStrategy);
  const elevenlabsKeyStrategy = normalizeKeyRotationStrategy(merged.elevenlabsKeyStrategy);

  await getPool().query(
    `INSERT INTO system_transcription_settings
       (id, gemini_api_key_enc, gemini_api_keys_enc, gemini_key_strategy, gemini_model, gemini_tts_model, gemini_voice,
        fish_api_key_enc, fish_api_keys_enc, fish_key_strategy, fish_model, fish_reference_id,
        elevenlabs_api_key_enc, elevenlabs_api_keys_enc, elevenlabs_key_strategy, elevenlabs_voice_id, elevenlabs_model_id,
        tts_provider_order, vocabulary, updated_at)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18, now())
     ON CONFLICT (id) DO UPDATE SET
       gemini_api_key_enc = EXCLUDED.gemini_api_key_enc,
       gemini_api_keys_enc = EXCLUDED.gemini_api_keys_enc,
       gemini_key_strategy = EXCLUDED.gemini_key_strategy,
       gemini_model = EXCLUDED.gemini_model,
       gemini_tts_model = EXCLUDED.gemini_tts_model,
       gemini_voice = EXCLUDED.gemini_voice,
       fish_api_key_enc = EXCLUDED.fish_api_key_enc,
       fish_api_keys_enc = EXCLUDED.fish_api_keys_enc,
       fish_key_strategy = EXCLUDED.fish_key_strategy,
       fish_model = EXCLUDED.fish_model,
       fish_reference_id = EXCLUDED.fish_reference_id,
       elevenlabs_api_key_enc = EXCLUDED.elevenlabs_api_key_enc,
       elevenlabs_api_keys_enc = EXCLUDED.elevenlabs_api_keys_enc,
       elevenlabs_key_strategy = EXCLUDED.elevenlabs_key_strategy,
       elevenlabs_voice_id = EXCLUDED.elevenlabs_voice_id,
       elevenlabs_model_id = EXCLUDED.elevenlabs_model_id,
       tts_provider_order = EXCLUDED.tts_provider_order,
       vocabulary = EXCLUDED.vocabulary,
       updated_at = now()`,
    [
      keyEncrypted,
      backupKeysEncrypted,
      geminiKeyStrategy,
      merged.geminiModel,
      merged.geminiTtsModel,
      merged.geminiVoice,
      fishKeyEncrypted,
      fishBackupKeysEncrypted,
      fishKeyStrategy,
      merged.fishModel || DEFAULT_FISH_TTS_MODEL,
      merged.fishReferenceId || '',
      elevenlabsKeyEncrypted,
      elevenlabsBackupKeysEncrypted,
      elevenlabsKeyStrategy,
      merged.elevenlabsVoiceId || DEFAULT_ELEVENLABS_VOICE_ID,
      merged.elevenlabsModelId || DEFAULT_ELEVENLABS_MODEL,
      JSON.stringify(providerOrder),
      merged.vocabulary,
    ]
  );
  return {
    ...merged,
    geminiKeyStrategy,
    fishKeyStrategy,
    elevenlabsKeyStrategy,
    ttsProviderOrder: providerOrder,
  };
}
