import { ensureDatabaseReady, getPool } from './db';
import { decryptSecret, encryptSecret } from './crypto';
import { maskKeyHint } from './aiConfigMask';
import {
  DEFAULT_KEY_ROTATION_STRATEGY,
  normalizeKeyRotationStrategy,
  type KeyRotationStrategy,
} from './keyRotationOptions';

/**
 * Web search settings for the assistant's web tools. Serper API keys are
 * stored encrypted at rest (AES-256-GCM) and never sent to browsers: a primary
 * key plus an optional list of backup keys that are tried in order when a key
 * is rejected, rate-limited or out of credits (same model as the AI provider
 * and Gemini transcription keys). An optional `SERPER_API_KEY` environment
 * variable acts as a fallback when no key is saved in the Admin Console.
 */

export const MAX_SERPER_KEYS = 20;

export interface WebSearchConfig {
  /** Primary Serper API key (empty when not configured). */
  serperApiKey: string;
  /** Additional backup keys tried in order after the primary. */
  serperApiKeys: string[];
  /** Strategy used to pick among primary + backup keys. */
  keyStrategy?: KeyRotationStrategy;
}

/**
 * Optional Serper-compatible endpoint override for self-hosted proxies and
 * tests (`FOLIO_SERPER_ENDPOINT_URL`). Loopback hosts are permitted only for
 * this explicit override; everything else still goes through safeFetch.
 */
export function getSerperEndpointOverride(): { endpointUrl: string; allowLocalEndpoint: boolean } | null {
  const raw = (process.env.FOLIO_SERPER_ENDPOINT_URL || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const allowLocalEndpoint = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    return { endpointUrl: url.toString(), allowLocalEndpoint };
  } catch {
    return null;
  }
}

export interface WebSearchConfigInput {
  serperApiKey?: string;
  clearSerperApiKey?: boolean;
  serperApiKeys?: string[];
  clearSerperApiKeys?: boolean;
  removeSerperBackupIndices?: number[];
  keyStrategy?: KeyRotationStrategy;
}

export interface MaskedWebSearchConfig {
  configured: boolean;
  hasSerperApiKey: boolean;
  serperApiKeyHint: string | null;
  /** Number of stored backup keys (excluding the primary). */
  backupKeyCount: number;
  /** Masked hints (…xxxx) for each stored backup key. */
  backupKeyHints: string[];
  /** Total active keys: primary + backups (from the Admin Console or the env fallback). */
  keyCount: number;
  /** Active key selection strategy. */
  keyStrategy: KeyRotationStrategy;
  /** Where the active key came from: admin console, env, or none. */
  source: 'admin' | 'env' | 'none';
  /** Set when a key clearly belongs to another provider (e.g. a Groq key). */
  keyWarning: string | null;
}

const FOREIGN_KEY_PREFIXES: Array<{ prefix: string; provider: string }> = [
  { prefix: 'gsk_', provider: 'Groq' },
  { prefix: 'sk-ant-', provider: 'Anthropic' },
  { prefix: 'sk-', provider: 'OpenAI' },
  { prefix: 'AIza', provider: 'Google' },
  { prefix: 'xai-', provider: 'xAI' },
  { prefix: 'hf_', provider: 'Hugging Face' },
  { prefix: 'pplx-', provider: 'Perplexity' },
  { prefix: 'tvly-', provider: 'Tavily' },
];

/**
 * Best-effort format check for a Serper API key. Catches the common mistake of
 * pasting a key from another provider (e.g. a Groq `gsk_…` key). Returns an
 * error message, or null when the key looks plausible (the Test button / a
 * real search is the final word).
 */
export function serperKeyFormatError(key: string): string | null {
  const clean = (key || '').trim();
  if (!clean) return 'Enter a Serper API key.';
  if (/\s/.test(clean)) return 'The Serper API key must not contain spaces or line breaks.';
  const foreign = FOREIGN_KEY_PREFIXES.find((f) => clean.startsWith(f.prefix));
  if (foreign) {
    return `This looks like a ${foreign.provider} API key (${foreign.prefix}…), not a Serper key. Paste the key from serper.dev instead.`;
  }
  if (clean.length < 20 || clean.length > 100 || !/^[A-Za-z0-9_-]+$/.test(clean)) {
    return 'That does not look like a Serper API key. Serper keys are 40-character strings from serper.dev.';
  }
  return null;
}

/** Trim, drop empties and the primary key, dedupe, and cap the backup list. */
export function cleanSerperKeys(keys: string[] | undefined, primary?: string): string[] {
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
    if (out.length >= MAX_SERPER_KEYS - 1) break;
  }
  return out;
}

/**
 * Ordered candidate keys: primary first, then backups (deduped, empties
 * filtered). Returns [] when web search is not configured.
 */
export function getSerperKeys(
  config: Pick<WebSearchConfig, 'serperApiKey' | 'serperApiKeys'>
): string[] {
  const keys: string[] = [];
  const primary = (config.serperApiKey || '').trim();
  if (primary) keys.push(primary);
  for (const raw of config.serperApiKeys || []) {
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

export function maskWebSearchConfig(config: WebSearchConfig): MaskedWebSearchConfig {
  const adminKeys = getSerperKeys(config);
  const storedBackups = cleanSerperKeys(config.serperApiKeys, config.serperApiKey);
  const envKey = (process.env.SERPER_API_KEY || '').trim();
  const source: MaskedWebSearchConfig['source'] = adminKeys.length > 0 ? 'admin' : envKey ? 'env' : 'none';
  const active = adminKeys.length > 0 ? adminKeys : envKey ? [envKey] : [];
  const primary = active[0] || '';
  // A wrong-provider key anywhere in the list is worth flagging.
  const warningKey = active.find((k) => serperKeyFormatError(k));
  return {
    configured: active.length > 0,
    hasSerperApiKey: active.length > 0,
    serperApiKeyHint: maskKeyHint(primary),
    backupKeyCount: Math.max(0, active.length - 1),
    backupKeyHints: storedBackups.map((k) => maskKeyHint(k) || '••••'),
    keyCount: active.length,
    keyStrategy: normalizeKeyRotationStrategy(config.keyStrategy),
    source,
    keyWarning: warningKey ? serperKeyFormatError(warningKey) : null,
  };
}

/**
 * Merge incoming settings with the stored secrets:
 * - blank/omitted serperApiKey keeps the stored primary key (clearSerperApiKey empties it)
 * - non-empty serperApiKeys appends to stored backups (deduped); clearSerperApiKeys empties
 *   stored backups first (and replaces them if new keys are also provided);
 *   removeSerperBackupIndices removes specific stored backups by index
 */
export function mergeWebSearchConfig(
  input: WebSearchConfigInput,
  existing: WebSearchConfig
): WebSearchConfig {
  let serperApiKey = existing.serperApiKey || '';
  if (input.clearSerperApiKey) {
    serperApiKey = '';
  } else if (typeof input.serperApiKey === 'string' && input.serperApiKey.trim() !== '') {
    serperApiKey = input.serperApiKey.trim();
  }

  let serperApiKeys = existing.serperApiKeys ? [...existing.serperApiKeys] : [];
  if (input.clearSerperApiKeys) {
    serperApiKeys = [];
  } else if (
    Array.isArray(input.removeSerperBackupIndices) &&
    input.removeSerperBackupIndices.length > 0
  ) {
    const toRemove = new Set(
      input.removeSerperBackupIndices.filter((n) => Number.isInteger(n) && n >= 0)
    );
    serperApiKeys = serperApiKeys.filter((_, idx) => !toRemove.has(idx));
  }
  if (Array.isArray(input.serperApiKeys)) {
    const incoming = cleanSerperKeys(input.serperApiKeys, serperApiKey);
    if (incoming.length > 0) {
      serperApiKeys = cleanSerperKeys([...serperApiKeys, ...incoming], serperApiKey);
    }
  }
  serperApiKeys = cleanSerperKeys(serperApiKeys, serperApiKey);
  const keyStrategy =
    input.keyStrategy !== undefined
      ? normalizeKeyRotationStrategy(input.keyStrategy)
      : normalizeKeyRotationStrategy(existing.keyStrategy);

  return { serperApiKey, serperApiKeys, keyStrategy };
}

interface StoredKeysRow {
  serper_api_key_enc: string | null;
  serper_api_keys_enc: string | null;
  key_strategy: string | null;
}

async function readStoredRow(): Promise<StoredKeysRow> {
  await ensureDatabaseReady();
  const res = await getPool().query<StoredKeysRow>(
    `SELECT serper_api_key_enc, serper_api_keys_enc, key_strategy FROM system_web_search_settings WHERE id = 1`
  );
  return (
    res.rows[0] ?? {
      serper_api_key_enc: null,
      serper_api_keys_enc: null,
      key_strategy: DEFAULT_KEY_ROTATION_STRATEGY,
    }
  );
}

function decodeBackups(stored: string | null | undefined): string[] {
  const plain = decryptSecret(stored);
  if (!plain) return [];
  try {
    const parsed = JSON.parse(plain);
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** Stored config (Admin Console only; no env fallback). */
export async function getStoredWebSearchConfig(): Promise<WebSearchConfig> {
  const row = await readStoredRow();
  const serperApiKey = decryptSecret(row.serper_api_key_enc).trim();
  const serperApiKeys = cleanSerperKeys(decodeBackups(row.serper_api_keys_enc), serperApiKey);
  return {
    serperApiKey,
    serperApiKeys,
    keyStrategy: normalizeKeyRotationStrategy(row.key_strategy),
  };
}

/**
 * The keys to use: Admin Console primary + backups first, then SERPER_API_KEY
 * from the env as an additional fallback when nothing is stored.
 */
export async function getWebSearchConfig(): Promise<WebSearchConfig> {
  const stored = await getStoredWebSearchConfig();
  if (stored.serperApiKey || stored.serperApiKeys.length > 0) return stored;
  return {
    serperApiKey: (process.env.SERPER_API_KEY || '').trim(),
    serperApiKeys: [],
    keyStrategy: stored.keyStrategy ?? DEFAULT_KEY_ROTATION_STRATEGY,
  };
}

export async function saveWebSearchConfig(input: WebSearchConfigInput): Promise<WebSearchConfig> {
  await ensureDatabaseReady();
  const existing = await getStoredWebSearchConfig();
  const merged = mergeWebSearchConfig(input, existing);
  const keyEncrypted = merged.serperApiKey ? encryptSecret(merged.serperApiKey) : null;
  const backupKeysEncrypted =
    merged.serperApiKeys.length > 0 ? encryptSecret(JSON.stringify(merged.serperApiKeys)) : null;
  const keyStrategy = normalizeKeyRotationStrategy(merged.keyStrategy);
  await getPool().query(
    `INSERT INTO system_web_search_settings (id, serper_api_key_enc, serper_api_keys_enc, key_strategy, updated_at)
     VALUES (1, $1, $2, $3, now())
     ON CONFLICT (id) DO UPDATE SET
       serper_api_key_enc = EXCLUDED.serper_api_key_enc,
       serper_api_keys_enc = EXCLUDED.serper_api_keys_enc,
       key_strategy = EXCLUDED.key_strategy,
       updated_at = now()`,
    [keyEncrypted, backupKeysEncrypted, keyStrategy]
  );
  return { ...merged, keyStrategy };
}

export async function isWebSearchConfigured(): Promise<boolean> {
  try {
    const cfg = await getWebSearchConfig();
    return getSerperKeys(cfg).length > 0;
  } catch {
    return false;
  }
}
