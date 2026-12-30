import { describe, expect, it } from 'vitest';
import {
  chunkHasModelOutput,
  computeModelHealthStatus,
  formatServiceModelLabel,
  isServiceApiFeature,
  sanitizeTelemetryError,
  SERVICE_API_FEATURES,
} from '@/lib/ai/telemetry';
import { maskAiConfig } from '@/lib/aiConfigMask';
import { usageWarningEmail } from '@/lib/email/templates';
import {
  applyRequestedModel,
  getEnabledModelOptions,
  sanitizeModelOptions,
} from '@/lib/modelOptions';
import {
  expandModelOptionsWithLibrary,
  normalizeModelOptionsForStorage,
} from '@/lib/logoLibrary';
import {
  buildElevenLabsTtsRequest,
  buildFishTtsRequest,
  DEFAULT_ELEVENLABS_MODEL,
  DEFAULT_ELEVENLABS_VOICE_ID,
  DEFAULT_FISH_TTS_MODEL,
  DEFAULT_TTS_PROVIDER_ORDER,
  normalizeElevenLabsModel,
  normalizeElevenLabsVoiceId,
  normalizeFishReferenceId,
  normalizeFishTtsModel,
  normalizeTtsProviderOrder,
} from '@/lib/backupTts';
import {
  getElevenLabsApiKeys,
  getFishApiKeys,
  maskTranscriptionConfig,
  mergeTranscriptionConfig,
} from '@/lib/transcriptionConfig';
import {
  aggregateElevenLabsCredits,
  aggregateFishCredits,
  parseNumericCredit,
} from '@/lib/voiceCredits';
import { EMPTY_AI_CONFIG } from '@/lib/types';

describe('AI telemetry helpers', () => {
  it('sanitizes errors and redacts tokens/keys', () => {
    const raw = 'Upstream failed with Bearer secret-token-123 and sk-abc1234567890\nnext line';
    const clean = sanitizeTelemetryError(raw);
    expect(clean).not.toContain('secret-token-123');
    expect(clean).not.toContain('sk-abc1234567890');
    expect(clean).not.toContain('\n');
    expect(clean).toContain('Bearer [redacted]');
    expect(clean).toContain('[redacted]');
  });

  it('detects real model output vs empty SSE keepalives and [DONE]', () => {
    expect(chunkHasModelOutput('')).toBe(false);
    expect(chunkHasModelOutput('data: [DONE]\n\n')).toBe(false);
    expect(chunkHasModelOutput('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n')).toBe(
      false
    );
    expect(chunkHasModelOutput('data: {"choices":[{"delta":{"content":""}}]}\n\n')).toBe(false);
    expect(chunkHasModelOutput('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n')).toBe(
      true
    );
    expect(
      chunkHasModelOutput(
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"search"}}]}}]}\n\n'
      )
    ).toBe(true);
  });

  it('classifies model health accurately', () => {
    expect(computeModelHealthStatus({ totalRequests: 0, successRate: 100 })).toBe('idle');
    expect(computeModelHealthStatus({ totalRequests: 10, successRate: 98 })).toBe('healthy');
    expect(computeModelHealthStatus({ totalRequests: 5, successRate: 70 })).toBe('degraded');
    expect(computeModelHealthStatus({ totalRequests: 4, successRate: 25 })).toBe('failing');
  });

  it('separates external service API features from LLM chat models and formats service labels', () => {
    expect(SERVICE_API_FEATURES).toEqual(['tts', 'web_search', 'web_fetch', 'transcription']);
    expect(isServiceApiFeature('tts')).toBe(true);
    expect(isServiceApiFeature('web_search')).toBe(true);
    expect(isServiceApiFeature('web_fetch')).toBe(true);
    expect(isServiceApiFeature('transcription')).toBe(true);
    expect(isServiceApiFeature('chat')).toBe(false);
    expect(isServiceApiFeature('study')).toBe(false);
    expect(isServiceApiFeature(null)).toBe(false);

    expect(formatServiceModelLabel('serper-search')).toBe('Serper Search API');
    expect(formatServiceModelLabel('web-fetch')).toBe('Web Page Reader');
    expect(formatServiceModelLabel('gpt-4o', 'GPT-4o')).toBe('GPT-4o');
    expect(formatServiceModelLabel('gemini-2.5-flash-preview-tts')).toBe(
      'gemini-2.5-flash-preview-tts'
    );
  });
});

describe('Disabled model hiding and enforcement', () => {
  const baseConfig = {
    ...EMPTY_AI_CONFIG,
    model: 'broken-model',
    models: [
      { id: 'broken-model', displayName: 'Broken Model', logo: '', disabled: true },
      { id: 'good-model', displayName: 'Good Model', logo: '' },
    ],
  };

  it('preserves disabled flag during sanitization and filters enabled models', () => {
    const sanitized = sanitizeModelOptions(baseConfig.models);
    expect(sanitized[0].disabled).toBe(true);
    expect(sanitized[1].disabled).toBeUndefined();

    const enabled = getEnabledModelOptions(baseConfig);
    expect(enabled.map((m) => m.id)).toEqual(['good-model']);
  });

  it('ignores client requests for disabled models and falls back to enabled model', () => {
    const applied = applyRequestedModel(baseConfig, 'broken-model');
    expect(applied.model).toBe('good-model');
    expect(applied.modelDisplayName).toBe('Good Model');
  });

  it('hides disabled models from workspace clients while keeping them visible to admins', () => {
    const workspaceMasked = maskAiConfig(baseConfig, { includeEndpointUrl: false });
    expect(workspaceMasked.models?.map((m) => m.id)).toEqual(['good-model']);
    expect(workspaceMasked.model).toBe('good-model');

    const adminMasked = maskAiConfig(baseConfig, { includeEndpointUrl: true });
    expect(adminMasked.models?.map((m) => m.id)).toEqual(['broken-model', 'good-model']);
    expect(adminMasked.models?.[0].disabled).toBe(true);
  });

  it('preserves disabled flag through logoLibrary storage normalization and expansion', () => {
    const normalized = normalizeModelOptionsForStorage(baseConfig.models, []);
    expect(normalized.models[0].disabled).toBe(true);
    expect(normalized.models[1].disabled).toBeUndefined();

    const expanded = expandModelOptionsWithLibrary(normalized.models, normalized.library);
    expect(expanded[0].disabled).toBe(true);
    expect(expanded[1].disabled).toBeUndefined();
  });
});

describe('Backup TTS providers (Fish Audio & ElevenLabs)', () => {
  it('normalizes and builds Fish Audio and ElevenLabs requests safely', () => {
    expect(normalizeFishTtsModel('s3-pro-free')).toBe('s3-pro-free');
    expect(normalizeFishTtsModel('s2.1-pro')).toBe('s2.1-pro');
    expect(normalizeFishTtsModel('s3-pro')).toBe('s3-pro');
    expect(normalizeFishTtsModel('bad model!!')).toBe(DEFAULT_FISH_TTS_MODEL);
    expect(normalizeFishReferenceId('933563129e564b19a115bedd57b7406a')).toBe(
      '933563129e564b19a115bedd57b7406a'
    );
    expect(normalizeFishReferenceId('invalid ref!')).toBe('');

    expect(buildFishTtsRequest('Hello world', 'abc_123')).toEqual({
      text: 'Hello world',
      format: 'mp3',
      reference_id: 'abc_123',
    });
    expect(buildFishTtsRequest('Hello world', '')).toEqual({
      text: 'Hello world',
      format: 'mp3',
    });

    expect(normalizeElevenLabsModel('eleven_flash_v2_5')).toBe('eleven_flash_v2_5');
    expect(normalizeElevenLabsModel('invalid model!')).toBe(DEFAULT_ELEVENLABS_MODEL);
    expect(normalizeElevenLabsVoiceId('')).toBe(DEFAULT_ELEVENLABS_VOICE_ID);
    expect(buildElevenLabsTtsRequest('Hello study', 'eleven_turbo_v2_5')).toEqual({
      text: 'Hello study',
      model_id: 'eleven_turbo_v2_5',
    });
  });

  it('merges and masks multiple Fish Audio and ElevenLabs keys without exposing secrets', () => {
    const existing = {
      geminiApiKey: 'AIza-test-gemini',
      geminiApiKeys: [],
      geminiModel: 'gemini-transcribe-live-1',
      geminiTtsModel: 'gemini-2.5-flash-preview-tts',
      geminiVoice: 'Kore',
      fishApiKey: 'fish-secret-9876',
      fishApiKeys: ['fish-backup-1111', 'fish-backup-2222'],
      fishModel: 's1',
      fishReferenceId: 'ref-123',
      elevenlabsApiKey: 'el-secret-4321',
      elevenlabsApiKeys: ['el-backup-5555'],
      elevenlabsVoiceId: DEFAULT_ELEVENLABS_VOICE_ID,
      elevenlabsModelId: DEFAULT_ELEVENLABS_MODEL,
      ttsProviderOrder: [...DEFAULT_TTS_PROVIDER_ORDER],
      vocabulary: '',
    };

    expect(getFishApiKeys(existing)).toEqual([
      'fish-secret-9876',
      'fish-backup-1111',
      'fish-backup-2222',
    ]);
    expect(getElevenLabsApiKeys(existing)).toEqual(['el-secret-4321', 'el-backup-5555']);

    const masked = maskTranscriptionConfig(existing);
    expect(masked.hasFishApiKey).toBe(true);
    expect(masked.fishApiKeyHint).toBe('…9876');
    expect(masked.fishBackupKeyCount).toBe(2);
    expect(masked.fishKeyCount).toBe(3);
    expect(masked.hasElevenlabsApiKey).toBe(true);
    expect(masked.elevenlabsApiKeyHint).toBe('…4321');
    expect(masked.elevenlabsBackupKeyCount).toBe(1);
    expect(masked.elevenlabsKeyCount).toBe(2);
    expect(JSON.stringify(masked)).not.toContain('fish-secret-9876');
    expect(JSON.stringify(masked)).not.toContain('fish-backup-1111');
    expect(JSON.stringify(masked)).not.toContain('el-secret-4321');
    expect(JSON.stringify(masked)).not.toContain('el-backup-5555');

    // Blank inputs keep existing keys & backups; explicit clear flags remove them
    const kept = mergeTranscriptionConfig({ fishModel: 's3-pro' }, existing);
    expect(kept.fishApiKey).toBe('fish-secret-9876');
    expect(kept.fishApiKeys).toEqual(['fish-backup-1111', 'fish-backup-2222']);
    expect(kept.fishModel).toBe('s3-pro');
    expect(kept.elevenlabsApiKey).toBe('el-secret-4321');
    expect(kept.elevenlabsApiKeys).toEqual(['el-backup-5555']);

    // Appending additional backup keys keeps existing stored backups instead of overwriting
    const appended = mergeTranscriptionConfig(
      { fishApiKeys: ['fish-backup-3333'], elevenlabsApiKeys: ['el-backup-6666'] },
      existing
    );
    expect(appended.fishApiKeys).toEqual([
      'fish-backup-1111',
      'fish-backup-2222',
      'fish-backup-3333',
    ]);
    expect(appended.elevenlabsApiKeys).toEqual(['el-backup-5555', 'el-backup-6666']);
    expect(maskTranscriptionConfig(appended).fishBackupKeyHints).toEqual([
      '…1111',
      '…2222',
      '…3333',
    ]);

    const cleared = mergeTranscriptionConfig(
      {
        clearFishApiKey: true,
        clearFishApiKeys: true,
        clearElevenlabsApiKey: true,
        clearElevenlabsApiKeys: true,
      },
      existing
    );
    expect(cleared.fishApiKey).toBe('');
    expect(cleared.fishApiKeys).toEqual([]);
    expect(cleared.elevenlabsApiKey).toBe('');
    expect(cleared.elevenlabsApiKeys).toEqual([]);
  });

  it('normalizes and merges custom TTS provider failover order', () => {
    expect(normalizeTtsProviderOrder(undefined)).toEqual(['gemini', 'fish', 'elevenlabs']);
    expect(normalizeTtsProviderOrder(['fish'])).toEqual(['fish', 'gemini', 'elevenlabs']);
    expect(normalizeTtsProviderOrder(['elevenlabs', 'fish', 'elevenlabs', 'bogus'])).toEqual([
      'elevenlabs',
      'fish',
      'gemini',
    ]);

    const existing = {
      geminiApiKey: 'AIza-test',
      geminiApiKeys: [],
      geminiModel: 'gemini-transcribe-live-1',
      geminiTtsModel: 'gemini-2.5-flash-preview-tts',
      geminiVoice: 'Kore',
      fishApiKey: 'fish-key',
      fishApiKeys: [],
      fishModel: 's3-pro-free',
      fishReferenceId: '',
      elevenlabsApiKey: 'el-key',
      elevenlabsApiKeys: [],
      elevenlabsVoiceId: DEFAULT_ELEVENLABS_VOICE_ID,
      elevenlabsModelId: DEFAULT_ELEVENLABS_MODEL,
      ttsProviderOrder: ['fish', 'elevenlabs', 'gemini'] as ('gemini' | 'fish' | 'elevenlabs')[],
      vocabulary: '',
    };

    // Omitting ttsProviderOrder preserves the stored custom order
    expect(mergeTranscriptionConfig({ fishModel: 's3-pro' }, existing).ttsProviderOrder).toEqual([
      'fish',
      'elevenlabs',
      'gemini',
    ]);

    // Providing a new order normalizes and saves it
    const updated = mergeTranscriptionConfig(
      { ttsProviderOrder: ['elevenlabs', 'gemini', 'fish'] },
      existing
    );
    expect(updated.ttsProviderOrder).toEqual(['elevenlabs', 'gemini', 'fish']);
    expect(maskTranscriptionConfig(updated).ttsProviderOrder).toEqual([
      'elevenlabs',
      'gemini',
      'fish',
    ]);
  });

  it('aggregates total limits and remaining credits across multiple Fish Audio and ElevenLabs keys', () => {
    expect(parseNumericCredit('9981.275')).toBeCloseTo(9981.275);
    expect(parseNumericCredit('1E+4')).toBe(10000);
    expect(parseNumericCredit('bad')).toBe(0);

    const el = aggregateElevenLabsCredits([
      {
        keyHint: '…1111',
        ok: true,
        tier: 'free',
        used: 3000,
        limit: 10000,
        remaining: 7000,
        resetAt: 2000,
      },
      {
        keyHint: '…2222',
        ok: true,
        tier: 'starter',
        used: 5000,
        limit: 30000,
        remaining: 25000,
        resetAt: 1500,
      },
      {
        keyHint: '…3333',
        ok: false,
        tier: '',
        used: 0,
        limit: 0,
        remaining: 0,
        resetAt: null,
        error: 'Invalid key',
      },
    ]);
    expect(el.totalKeys).toBe(3);
    expect(el.validKeys).toBe(2);
    expect(el.errorKeys).toBe(1);
    expect(el.totalLimit).toBe(40000);
    expect(el.totalUsed).toBe(8000);
    expect(el.totalRemaining).toBe(32000);
    expect(el.earliestResetAt).toBe(1500);

    const fish = aggregateFishCredits(
      [
        {
          keyHint: '…aaaa',
          ok: true,
          packageBalance: 9083,
          packageTotal: 10000,
          packageTier: 'free',
          packageResetAt: 3000,
          availableCredit: 12.5,
          packageCredit: 2.5,
          totalCredit: 15,
          topUpTotal: 20,
          balanceStatus: 'normal',
          hasFreeCredit: true,
        },
        {
          keyHint: '…bbbb',
          ok: true,
          packageBalance: 5000,
          packageTotal: 10000,
          packageTier: 'free',
          packageResetAt: 2500,
          availableCredit: 7.25,
          packageCredit: 0,
          totalCredit: 7.25,
          topUpTotal: 10,
          balanceStatus: 'normal',
          hasFreeCredit: false,
        },
      ],
      's3-pro-free'
    );
    expect(fish.totalKeys).toBe(2);
    expect(fish.validKeys).toBe(2);
    expect(fish.totalPackageBalance).toBe(14083);
    expect(fish.totalPackageLimit).toBe(20000);
    expect(fish.earliestResetAt).toBe(2500);
    expect(fish.totalAvailableCredit).toBe(19.75);
    expect(fish.totalPackageCredit).toBe(2.5);
    expect(fish.totalRemaining).toBe(22.25);
    expect(fish.totalTopUp).toBe(30);
    expect(fish.activeModel).toBe('s3-pro-free');
  });
});

describe('Usage warning email template', () => {
  it('renders escaped HTML and plain-text notice with request stats', () => {
    const rendered = usageWarningEmail({
      name: 'Alex <Admin>',
      reason: 'Excessive AI request volume',
      message: 'Please pause your script <script>alert(1)</script>',
      requestCount: 1420,
      windowLabel: 'last 24 hours',
      appUrl: 'https://folio-ai-notes.vercel.app',
    });

    expect(rendered.subject).toContain('Fair-use notice');
    expect(rendered.html).toContain('1,420 (last 24 hours)');
    expect(rendered.html).not.toContain('<script>alert(1)</script>');
    expect(rendered.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(rendered.text).toContain('Excessive AI request volume');
    expect(rendered.text).toContain('1420 (last 24 hours)');
  });
});
