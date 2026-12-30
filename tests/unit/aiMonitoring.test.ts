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
