import { AiConfig, AiProviderProfile } from './types';
import { isValidModelLogoDataUrl } from './modelLogo';
import { sanitizeModelOptions } from './modelOptions';
import { sanitizeLogoLibrary } from './logoLibrary';
import { normalizeKeyRotationStrategy } from './keyRotationOptions';

export function maskKeyHint(key: string | null | undefined): string | null {
  const trimmed = (key || '').trim();
  if (!trimmed) return null;
  return trimmed.length <= 4 ? '••••' : `…${trimmed.slice(-4)}`;
}

export interface AiConfigMergeInput extends Partial<AiConfig> {
  clearApiKey?: boolean;
  clearApiKeys?: boolean;
  removeApiKeyIndices?: number[];
  endpointConfigured?: boolean;
  hasApiKey?: boolean;
  apiKeyHint?: string | null;
  backupKeyCount?: number;
  backupKeyHints?: string[];
}

/**
 * Return a safe config for clients. Secrets are never included.
 * - includeEndpointUrl: true for the admin console (needs to edit the URL),
 *   false for the regular workspace payload.
 */
export function maskAiConfig(
  config: AiConfig,
  opts: {
    includeEndpointUrl?: boolean;
    includeLogoLibrary?: boolean;
    /** Include admin-only details (apiKeyHint, systemPrompt, backupKeyCount). Defaults to true when includeEndpointUrl is true. */
    includeAdminDetails?: boolean;
  } = {}
): AiConfig {
  const apiKeys = config.apiKeys || [];
  const includeAdmin = opts.includeAdminDetails ?? Boolean(opts.includeEndpointUrl);
  const allModels = sanitizeModelOptions(config.models);
  const visibleModels = includeAdmin ? allModels : allModels.filter((m) => !m.disabled);
  const activeEnabled =
    !includeAdmin && visibleModels.length > 0
      ? visibleModels.find((m) => m.id === config.model) ?? visibleModels[0]
      : null;
  const masked: AiConfig = {
    provider: config.provider,
    endpointUrl: opts.includeEndpointUrl ? config.endpointUrl : '',
    model: activeEnabled ? activeEnabled.id : config.model,
    modelDisplayName: activeEnabled ? activeEnabled.displayName || '' : config.modelDisplayName || '',
    modelLogo: activeEnabled ? activeEnabled.logo || '' : config.modelLogo || '',
    models: visibleModels,
    apiKey: '',
    apiKeys: [],
    ...(includeAdmin
      ? { apiKeyStrategy: normalizeKeyRotationStrategy(config.apiKeyStrategy) }
      : {}),
    temperature: config.temperature,
    tone: config.tone,
    systemPrompt: includeAdmin ? config.systemPrompt : '',
    activeProfileId: includeAdmin ? config.activeProfileId ?? null : null,
    endpointConfigured: Boolean(config.endpointUrl),
    hasApiKey: Boolean(config.apiKey),
    apiKeyHint: includeAdmin ? maskKeyHint(config.apiKey) : null,
    backupKeyCount: includeAdmin ? apiKeys.length : 0,
    ...(includeAdmin
      ? { backupKeyHints: apiKeys.map((k) => maskKeyHint(k) || '••••') }
      : {}),
  };
  if (opts.includeLogoLibrary) {
    masked.logoLibrary = sanitizeLogoLibrary(config.logoLibrary);
  }
  return masked;
}

export function maskAiProviderProfile(
  profile: AiProviderProfile,
  opts: { includeEndpointUrl?: boolean } = { includeEndpointUrl: true }
): AiProviderProfile {
  const apiKeys = profile.apiKeys || [];
  return {
    ...profile,
    modelDisplayName: profile.modelDisplayName || '',
    modelLogo: profile.modelLogo || '',
    models: sanitizeModelOptions(profile.models),
    endpointUrl: opts.includeEndpointUrl ? profile.endpointUrl : '',
    apiKey: '',
    apiKeys: [],
    apiKeyStrategy: normalizeKeyRotationStrategy(profile.apiKeyStrategy),
    endpointConfigured: Boolean(profile.endpointUrl),
    hasApiKey: Boolean(profile.apiKey),
    apiKeyHint: maskKeyHint(profile.apiKey),
    backupKeyCount: apiKeys.length,
    backupKeyHints: apiKeys.map((k) => maskKeyHint(k) || '••••'),
  };
}

function cleanKeys(keys: string[] | undefined, primary?: string): string[] {
  if (!Array.isArray(keys)) return [];
  const primaryTrimmed = (primary || '').trim();
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of keys) {
    const k = (raw || '').trim();
    if (!k || k === primaryTrimmed || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= 20) break;
  }
  return out;
}

function applyRemoveIndices(existing: string[], removeIndices?: number[]): string[] {
  if (!Array.isArray(removeIndices) || removeIndices.length === 0) return existing;
  const toRemove = new Set(removeIndices.filter((n) => Number.isInteger(n) && n >= 0));
  return existing.filter((_, idx) => !toRemove.has(idx));
}

/**
 * Merge incoming config updates with existing stored secrets.
 * - blank/omitted apiKey keeps the stored key (explicit clearApiKey empties it)
 * - non-empty apiKeys appends to stored backups (deduped); clearApiKeys empties
 *   stored backups first (and replaces them if apiKeys is also provided);
 *   removeApiKeyIndices removes specific stored backups by index
 * - blank/omitted fields preserve existing values
 */
export function mergeAiConfigSecrets(input: AiConfigMergeInput, existing: AiConfig): AiConfig {
  const provider =
    input.provider === 'custom' || input.provider === 'local' ? input.provider : existing.provider;
  const endpointUrl =
    typeof input.endpointUrl === 'string' && input.endpointUrl.trim()
      ? input.endpointUrl.trim()
      : existing.endpointUrl;
  let model =
    typeof input.model === 'string' && input.model.trim() ? input.model.trim() : existing.model;
  let modelDisplayName =
    typeof input.modelDisplayName === 'string'
      ? input.modelDisplayName.trim().slice(0, 120)
      : existing.modelDisplayName || '';
  let modelLogo = existing.modelLogo || '';
  if (typeof input.modelLogo === 'string') {
    const candidate = input.modelLogo.trim();
    if (!candidate) modelLogo = '';
    else if (isValidModelLogoDataUrl(candidate)) modelLogo = candidate;
  }
  const models =
    input.models !== undefined
      ? sanitizeModelOptions(input.models)
      : sanitizeModelOptions(existing.models);
  if (models.length > 0) {
    const enabled = models.filter((m) => !m.disabled);
    const preferredPool = enabled.length > 0 ? enabled : models;
    const active = preferredPool.find((m) => m.id === model) || preferredPool[0];
    model = active.id;
    modelDisplayName = active.displayName || '';
    modelLogo = active.logo || '';
  }

  let apiKey = existing.apiKey || '';
  if (input.clearApiKey) {
    apiKey = '';
  } else if (typeof input.apiKey === 'string' && input.apiKey.trim() !== '') {
    apiKey = input.apiKey.trim();
  }

  let apiKeys = existing.apiKeys ? [...existing.apiKeys] : [];
  if (input.clearApiKeys) {
    apiKeys = [];
  } else if (Array.isArray(input.removeApiKeyIndices) && input.removeApiKeyIndices.length > 0) {
    apiKeys = applyRemoveIndices(apiKeys, input.removeApiKeyIndices);
  }
  if (Array.isArray(input.apiKeys)) {
    const incoming = cleanKeys(input.apiKeys, apiKey);
    if (incoming.length > 0) {
      apiKeys = cleanKeys([...apiKeys, ...incoming], apiKey);
    }
  }
  apiKeys = cleanKeys(apiKeys, apiKey);

  const temperature =
    typeof input.temperature === 'number' && Number.isFinite(input.temperature)
      ? input.temperature
      : existing.temperature;
  const tone =
    input.tone === 'concise' || input.tone === 'executive' || input.tone === 'detailed'
      ? input.tone
      : existing.tone;
  const systemPrompt =
    typeof input.systemPrompt === 'string' ? input.systemPrompt : existing.systemPrompt;
  const activeProfileId =
    input.activeProfileId !== undefined
      ? input.activeProfileId ?? null
      : existing.activeProfileId ?? null;

  const apiKeyStrategy =
    input.apiKeyStrategy !== undefined
      ? normalizeKeyRotationStrategy(input.apiKeyStrategy)
      : normalizeKeyRotationStrategy(existing.apiKeyStrategy);

  return {
    provider,
    endpointUrl,
    model,
    modelDisplayName,
    modelLogo,
    models,
    apiKey,
    apiKeys,
    apiKeyStrategy,
    temperature,
    tone,
    systemPrompt,
    activeProfileId,
  };
}
