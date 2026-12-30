import { describe, expect, it } from 'vitest';
import {
  maskAiConfig,
  maskAiProviderProfile,
  mergeAiConfigSecrets,
} from '@/lib/aiConfigMask';
import { AiConfig, AiProviderProfile, EMPTY_AI_CONFIG } from '@/lib/types';

const REAL_CONFIG: AiConfig = {
  provider: 'custom',
  endpointUrl: 'https://api.example.com/v1/chat/completions',
  model: 'gpt-4o-mini',
  modelDisplayName: 'GPT-4o mini (fast)',
  apiKey: 'sk-supersecret-1234',
  apiKeys: ['sk-backup-0001', 'sk-backup-0002'],
  temperature: 0.5,
  tone: 'detailed',
  systemPrompt: 'Be helpful.',
  activeProfileId: '11111111-1111-1111-1111-111111111111',
};

describe('maskAiConfig', () => {
  it('never exposes keys, endpoint URL, or admin-only details to workspace clients', () => {
    const masked = maskAiConfig(REAL_CONFIG, { includeEndpointUrl: false });
    expect(masked.apiKey).toBe('');
    expect(masked.apiKeys).toEqual([]);
    expect(masked.endpointUrl).toBe('');
    expect(masked.endpointConfigured).toBe(true);
    expect(masked.hasApiKey).toBe(true);
    expect(masked.apiKeyHint).toBeNull();
    expect(masked.systemPrompt).toBe('');
    expect(masked.backupKeyCount).toBe(0);
    expect(masked.backupKeyHints).toBeUndefined();
    expect(masked.modelDisplayName).toBe('GPT-4o mini (fast)');
    expect(masked.activeProfileId).toBeNull();
    expect(JSON.stringify(masked)).not.toContain('sk-supersecret');
    expect(JSON.stringify(masked)).not.toContain('api.example.com');
  });

  it('includes endpoint URL and admin details for admins when requested', () => {
    const masked = maskAiConfig(REAL_CONFIG, { includeEndpointUrl: true });
    expect(masked.endpointUrl).toBe(REAL_CONFIG.endpointUrl);
    expect(masked.apiKey).toBe('');
    expect(masked.apiKeys).toEqual([]);
    expect(masked.endpointConfigured).toBe(true);
    expect(masked.hasApiKey).toBe(true);
    expect(masked.apiKeyHint).toBe('…1234');
    expect(masked.backupKeyCount).toBe(2);
    expect(masked.backupKeyHints).toEqual(['…0001', '…0002']);
    expect(masked.activeProfileId).toBe(REAL_CONFIG.activeProfileId);
  });

  it('reports empty config properly', () => {
    const masked = maskAiConfig({ ...EMPTY_AI_CONFIG, endpointUrl: '' });
    expect(masked.endpointConfigured).toBe(false);
    expect(masked.hasApiKey).toBe(false);
    expect(masked.apiKeyHint).toBeNull();
    expect(masked.backupKeyCount).toBe(0);
    expect(masked.backupKeyHints).toBeUndefined();
  });

  it('masks provider profiles and hides keys', () => {
    const profile: AiProviderProfile = {
      id: '22222222-2222-2222-2222-222222222222',
      name: 'Primary',
      provider: 'custom',
      endpointUrl: 'https://api.example.com/v1',
      model: 'gpt-4o',
      apiKey: 'sk-profile-secret-9876',
      apiKeys: ['sk-backup-1'],
      temperature: 0.2,
      tone: 'concise',
      systemPrompt: '',
      updatedAt: 1700000000000,
    };
    const masked = maskAiProviderProfile(profile);
    expect(masked.apiKey).toBe('');
    expect(masked.apiKeys).toEqual([]);
    expect(masked.endpointUrl).toBe(profile.endpointUrl);
    expect(masked.hasApiKey).toBe(true);
    expect(masked.apiKeyHint).toBe('…9876');
    expect(masked.backupKeyCount).toBe(1);
    expect(JSON.stringify(masked)).not.toContain('sk-profile-secret');

    const workspaceMasked = maskAiProviderProfile(profile, { includeEndpointUrl: false });
    expect(workspaceMasked.endpointUrl).toBe('');
    expect(workspaceMasked.endpointConfigured).toBe(true);
  });
});

describe('mergeAiConfigSecrets', () => {
  it('preserves stored secrets when incoming fields are blank or omitted', () => {
    const merged = mergeAiConfigSecrets(
      { provider: 'custom', endpointUrl: '', model: '', apiKey: '', apiKeys: [] },
      REAL_CONFIG
    );
    expect(merged.apiKey).toBe(REAL_CONFIG.apiKey);
    expect(merged.apiKeys).toEqual(REAL_CONFIG.apiKeys);
    expect(merged.endpointUrl).toBe(REAL_CONFIG.endpointUrl);
    expect(merged.model).toBe(REAL_CONFIG.model);
    expect(merged.modelDisplayName).toBe(REAL_CONFIG.modelDisplayName);
    expect(merged.temperature).toBe(REAL_CONFIG.temperature);
    expect(merged.tone).toBe(REAL_CONFIG.tone);
    expect(merged.systemPrompt).toBe(REAL_CONFIG.systemPrompt);
    expect(merged.activeProfileId).toBe(REAL_CONFIG.activeProfileId);
  });

  it('appends new backup keys by default and replaces when clearApiKeys is also set', () => {
    const appended = mergeAiConfigSecrets(
      { apiKey: 'sk-new-primary', apiKeys: ['sk-new-backup-1', 'sk-new-backup-1', ' sk-new-backup-2 '] },
      REAL_CONFIG
    );
    expect(appended.apiKey).toBe('sk-new-primary');
    expect(appended.apiKeys).toEqual([
      'sk-backup-0001',
      'sk-backup-0002',
      'sk-new-backup-1',
      'sk-new-backup-2',
    ]);

    const replaced = mergeAiConfigSecrets(
      { clearApiKeys: true, apiKeys: ['sk-new-backup-1', 'sk-new-backup-2'] },
      REAL_CONFIG
    );
    expect(replaced.apiKeys).toEqual(['sk-new-backup-1', 'sk-new-backup-2']);

    const removedOne = mergeAiConfigSecrets(
      { removeApiKeyIndices: [0], apiKeys: ['sk-new-backup-3'] },
      REAL_CONFIG
    );
    expect(removedOne.apiKeys).toEqual(['sk-backup-0002', 'sk-new-backup-3']);
  });

  it('clears secrets when explicit clear flags are set', () => {
    const clearedPrimary = mergeAiConfigSecrets({ clearApiKey: true }, REAL_CONFIG);
    expect(clearedPrimary.apiKey).toBe('');
    expect(clearedPrimary.apiKeys).toEqual(REAL_CONFIG.apiKeys);

    const clearedBackups = mergeAiConfigSecrets({ clearApiKeys: true }, REAL_CONFIG);
    expect(clearedBackups.apiKey).toBe(REAL_CONFIG.apiKey);
    expect(clearedBackups.apiKeys).toEqual([]);

    const clearedBoth = mergeAiConfigSecrets(
      { clearApiKey: true, clearApiKeys: true },
      REAL_CONFIG
    );
    expect(clearedBoth.apiKey).toBe('');
    expect(clearedBoth.apiKeys).toEqual([]);
  });

  it('updates plain fields while keeping existing secrets', () => {
    const merged = mergeAiConfigSecrets(
      {
        provider: 'local',
        endpointUrl: 'http://localhost:11434/v1/chat/completions',
        model: 'llama3.2',
        temperature: 0.1,
        tone: 'executive',
        systemPrompt: 'New prompt',
        activeProfileId: null,
      },
      REAL_CONFIG
    );
    expect(merged.provider).toBe('local');
    expect(merged.endpointUrl).toBe('http://localhost:11434/v1/chat/completions');
    expect(merged.model).toBe('llama3.2');
    expect(merged.temperature).toBe(0.1);
    expect(merged.tone).toBe('executive');
    expect(merged.systemPrompt).toBe('New prompt');
    expect(merged.activeProfileId).toBeNull();
    expect(merged.apiKey).toBe(REAL_CONFIG.apiKey);
    expect(merged.apiKeys).toEqual(REAL_CONFIG.apiKeys);
  });

  it('sets, clears, and truncates the model display name', () => {
    const renamed = mergeAiConfigSecrets(
      { modelDisplayName: '  DeepSeek Flash  ' },
      REAL_CONFIG
    );
    expect(renamed.modelDisplayName).toBe('DeepSeek Flash');

    const cleared = mergeAiConfigSecrets({ modelDisplayName: '   ' }, REAL_CONFIG);
    expect(cleared.modelDisplayName).toBe('');

    const long = mergeAiConfigSecrets(
      { modelDisplayName: 'x'.repeat(200) },
      REAL_CONFIG
    );
    expect(long.modelDisplayName).toHaveLength(120);
  });

  it('falls back to EMPTY_AI_CONFIG defaults when used as existing', () => {
    const merged = mergeAiConfigSecrets({ apiKey: 'sk-only-key' }, EMPTY_AI_CONFIG);
    expect(merged.apiKey).toBe('sk-only-key');
    expect(merged.apiKeys).toEqual([]);
    expect(merged.provider).toBe(EMPTY_AI_CONFIG.provider);
    expect(merged.model).toBe(EMPTY_AI_CONFIG.model);
    // Blank apiKeys in input do not wipe existing backup keys
    const kept = mergeAiConfigSecrets({ apiKeys: [] }, REAL_CONFIG);
    expect(kept.apiKeys).toEqual(REAL_CONFIG.apiKeys);
  });
});
