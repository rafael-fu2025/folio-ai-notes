import { AiConfig, AiProviderProfile } from './types';

export function maskKeyHint(key: string | null | undefined): string | null {
  const trimmed = (key || '').trim();
  if (!trimmed) return null;
  return trimmed.length <= 4 ? '••••' : `…${trimmed.slice(-4)}`;
}

export interface AiConfigMergeInput extends Partial<AiConfig> {
  clearApiKey?: boolean;
  clearApiKeys?: boolean;
  endpointConfigured?: boolean;
  hasApiKey?: boolean;
  apiKeyHint?: string | null;
  backupKeyCount?: number;
}

/**
 * Return a safe config for clients. Secrets are never included.
 * - includeEndpointUrl: true for the admin console (needs to edit the URL),
 *   false for the regular workspace payload.
 */
export function maskAiConfig(config: AiConfig, opts: { includeEndpointUrl?: boolean } = {}): AiConfig {
  const apiKeys = config.apiKeys || [];
  return {
    provider: config.provider,
    endpointUrl: opts.includeEndpointUrl ? config.endpointUrl : '',
    model: config.model,
    modelDisplayName: config.modelDisplayName || '',
    apiKey: '',
    apiKeys: [],
    temperature: config.temperature,
    tone: config.tone,
    systemPrompt: config.systemPrompt,
    activeProfileId: config.activeProfileId ?? null,
    endpointConfigured: Boolean(config.endpointUrl),
    hasApiKey: Boolean(config.apiKey),
    apiKeyHint: maskKeyHint(config.apiKey),
    backupKeyCount: apiKeys.length,
  };
}

export function maskAiProviderProfile(
  profile: AiProviderProfile,
  opts: { includeEndpointUrl?: boolean } = { includeEndpointUrl: true }
): AiProviderProfile {
  const apiKeys = profile.apiKeys || [];
  return {
    ...profile,
    modelDisplayName: profile.modelDisplayName || '',
    endpointUrl: opts.includeEndpointUrl ? profile.endpointUrl : '',
    apiKey: '',
    apiKeys: [],
    endpointConfigured: Boolean(profile.endpointUrl),
    hasApiKey: Boolean(profile.apiKey),
    apiKeyHint: maskKeyHint(profile.apiKey),
    backupKeyCount: apiKeys.length,
  };
}

function cleanKeys(keys: string[] | undefined): string[] {
  if (!Array.isArray(keys)) return [];
  return Array.from(new Set(keys.map((k) => (k || '').trim()).filter(Boolean)));
}

/**
 * Merge incoming config updates with existing stored secrets.
 * - blank/omitted apiKey keeps the stored key (explicit clearApiKey empties it)
 * - non-empty apiKeys replaces backup keys (clearApiKeys empties them)
 * - blank/omitted fields preserve existing values
 */
export function mergeAiConfigSecrets(input: AiConfigMergeInput, existing: AiConfig): AiConfig {
  const provider =
    input.provider === 'custom' || input.provider === 'local' ? input.provider : existing.provider;
  const endpointUrl =
    typeof input.endpointUrl === 'string' && input.endpointUrl.trim()
      ? input.endpointUrl.trim()
      : existing.endpointUrl;
  const model =
    typeof input.model === 'string' && input.model.trim() ? input.model.trim() : existing.model;
  const modelDisplayName =
    typeof input.modelDisplayName === 'string'
      ? input.modelDisplayName.trim().slice(0, 120)
      : existing.modelDisplayName || '';

  let apiKey = existing.apiKey || '';
  if (input.clearApiKey) {
    apiKey = '';
  } else if (typeof input.apiKey === 'string' && input.apiKey.trim() !== '') {
    apiKey = input.apiKey.trim();
  }

  let apiKeys = existing.apiKeys ? [...existing.apiKeys] : [];
  if (input.clearApiKeys) {
    apiKeys = [];
  } else if (Array.isArray(input.apiKeys)) {
    const cleaned = cleanKeys(input.apiKeys);
    if (cleaned.length > 0) apiKeys = cleaned;
  }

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

  return {
    provider,
    endpointUrl,
    model,
    modelDisplayName,
    apiKey,
    apiKeys,
    temperature,
    tone,
    systemPrompt,
    activeProfileId,
  };
}
