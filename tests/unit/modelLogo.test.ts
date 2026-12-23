import { describe, expect, it } from 'vitest';
import {
  MODEL_LOGO_MAX_BYTES,
  MODEL_LOGO_MIME_TYPES,
  isValidModelLogoDataUrl,
} from '@/lib/modelLogo';
import { maskAiConfig, mergeAiConfigSecrets } from '@/lib/aiConfigMask';
import { aiConfigSchema } from '@/lib/validation';
import { EMPTY_AI_CONFIG, type AiConfig } from '@/lib/types';

const PNG_LOGO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

describe('model logo helpers', () => {
  it('accepts raster image data URLs and rejects unsafe/invalid URLs', () => {
    expect(isValidModelLogoDataUrl(PNG_LOGO)).toBe(true);
    expect(isValidModelLogoDataUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe(true);
    expect(isValidModelLogoDataUrl('data:image/webp;base64,UklGRg==')).toBe(true);
    expect(isValidModelLogoDataUrl('data:image/gif;base64,R0lGODlh')).toBe(true);
    expect(isValidModelLogoDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isValidModelLogoDataUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
    expect(isValidModelLogoDataUrl('https://example.com/logo.png')).toBe(false);
    expect(isValidModelLogoDataUrl('data:image/png;base64,')).toBe(false);
    expect(isValidModelLogoDataUrl('data:image/png;base64,not base64!')).toBe(false);
    expect(isValidModelLogoDataUrl('')).toBe(false);
    expect(MODEL_LOGO_MIME_TYPES).toContain('image/png');
    expect(MODEL_LOGO_MAX_BYTES).toBe(512 * 1024);
  });

  it('validates modelLogo in aiConfigSchema and clears with empty string', () => {
    expect(aiConfigSchema.safeParse({ modelLogo: PNG_LOGO }).success).toBe(true);
    expect(aiConfigSchema.safeParse({ modelLogo: '' }).success).toBe(true);
    expect(aiConfigSchema.safeParse({ modelLogo: 'not-a-logo' }).success).toBe(false);
    expect(
      aiConfigSchema.safeParse({ modelLogo: 'data:image/svg+xml;base64,PHN2Zz4=' }).success
    ).toBe(false);
  });

  it('preserves, updates, clears, and ignores invalid logos during config merge', () => {
    const base: AiConfig = { ...EMPTY_AI_CONFIG, modelLogo: PNG_LOGO };
    expect(mergeAiConfigSecrets({}, base).modelLogo).toBe(PNG_LOGO);
    expect(mergeAiConfigSecrets({ modelLogo: 'https://bad/logo.png' }, base).modelLogo).toBe(
      PNG_LOGO
    );
    expect(mergeAiConfigSecrets({ modelLogo: '' }, base).modelLogo).toBe('');
    expect(
      mergeAiConfigSecrets({ modelLogo: 'data:image/gif;base64,R0lGODlh' }, EMPTY_AI_CONFIG)
        .modelLogo
    ).toBe('data:image/gif;base64,R0lGODlh');
  });

  it('masks configs while keeping the non-secret logo available to clients', () => {
    const masked = maskAiConfig({ ...EMPTY_AI_CONFIG, modelLogo: PNG_LOGO });
    expect(masked.modelLogo).toBe(PNG_LOGO);
    expect(masked.apiKey).toBe('');
    expect(masked.apiKeys).toEqual([]);
  });
});
