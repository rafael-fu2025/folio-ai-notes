import { describe, expect, it } from 'vitest';
import {
  activeModelLogo,
  expandModelOptionsWithLibrary,
  normalizeModelOptionsForStorage,
  sanitizeLogoLibrary,
} from '@/lib/logoLibrary';
import { maskAiConfig, mergeAiConfigSecrets } from '@/lib/aiConfigMask';
import { EMPTY_AI_CONFIG, type AiConfig } from '@/lib/types';

const PNG_A =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
const PNG_B =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('model logo library', () => {
  it('sanitizes entries, dedupes by image content and drops invalid logos', () => {
    const library = sanitizeLogoLibrary([
      { id: 'claude', name: 'Claude', logo: PNG_A, createdAt: 1 },
      { id: 'claude-copy', name: 'Claude copy', logo: PNG_A, createdAt: 2 },
      { id: 'bad-id !', name: 'Gemini', logo: PNG_B },
      { id: 'invalid', name: 'Bad', logo: 'https://example.com/logo.png' },
      null,
    ]);
    expect(library).toHaveLength(2);
    expect(library[0]).toMatchObject({ id: 'claude', name: 'Claude', logo: PNG_A });
    expect(library[1].logo).toBe(PNG_B);
    expect(library[1].name).toBe('Gemini');
    expect(library[1].id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(sanitizeLogoLibrary(JSON.stringify(library))).toEqual(library);
    expect(sanitizeLogoLibrary('not json')).toEqual([]);
    expect(sanitizeLogoLibrary(undefined)).toEqual([]);
  });

  it('stores each unique logo once and references it from multiple models', () => {
    const models = [
      { id: 'claude-sonnet', displayName: 'Sonnet', logo: PNG_A },
      { id: 'claude-haiku', displayName: 'Haiku', logo: PNG_A },
      { id: 'gemini', displayName: 'Gemini', logo: PNG_B },
      { id: 'plain', displayName: 'Plain', logo: '' },
    ];
    const first = normalizeModelOptionsForStorage(models, []);
    expect(first.library).toHaveLength(2);
    expect(first.library.filter((entry) => entry.logo === PNG_A)).toHaveLength(1);
    const claudeEntry = first.library.find((entry) => entry.logo === PNG_A)!;
    const geminiEntry = first.library.find((entry) => entry.logo === PNG_B)!;
    expect(first.models).toEqual([
      { id: 'claude-sonnet', displayName: 'Sonnet', logoId: claudeEntry.id },
      { id: 'claude-haiku', displayName: 'Haiku', logoId: claudeEntry.id },
      { id: 'gemini', displayName: 'Gemini', logoId: geminiEntry.id },
      { id: 'plain', displayName: 'Plain' },
    ]);
    // Stored model options contain no embedded image data.
    expect(JSON.stringify(first.models)).not.toContain('data:image');

    // Expanding resolves each model's logo from the single library entry.
    const expanded = expandModelOptionsWithLibrary(first.models, first.library);
    expect(expanded[0].logo).toBe(PNG_A);
    expect(expanded[1].logo).toBe(PNG_A);
    expect(expanded[1].logoId).toBe(claudeEntry.id);
    expect(expanded[2].logo).toBe(PNG_B);
    expect(expanded[3].logo).toBe('');
    expect(activeModelLogo(expanded, 'claude-haiku')).toBe(PNG_A);
    expect(activeModelLogo(expanded, 'missing')).toBe(PNG_A);
    expect(activeModelLogo(expanded, 'plain')).toBe('');
  });

  it('reuses an existing library entry when a model references logoId only', () => {
    const library = [{ id: 'claude', name: 'Claude', logo: PNG_A, createdAt: 1 }];
    const stored = normalizeModelOptionsForStorage(
      [
        { id: 'claude-4', displayName: 'Claude 4', logoId: 'claude' },
        { id: 'claude-4-mini', displayName: 'Mini', logoId: 'claude' },
      ],
      library
    );
    expect(stored.library).toEqual(library);
    expect(stored.models).toEqual([
      { id: 'claude-4', displayName: 'Claude 4', logoId: 'claude' },
      { id: 'claude-4-mini', displayName: 'Mini', logoId: 'claude' },
    ]);
  });

  it('replaces an inline logo that differs from the referenced library entry', () => {
    const library = [{ id: 'claude', name: 'Claude', logo: PNG_A, createdAt: 1 }];
    const stored = normalizeModelOptionsForStorage(
      [{ id: 'claude-4', displayName: 'Claude 4', logo: PNG_B, logoId: 'claude' }],
      library
    );
    expect(stored.models).toHaveLength(1);
    const newId = stored.models[0].logoId;
    expect(newId).toBeTruthy();
    expect(newId).not.toBe('claude');
    expect(stored.library).toHaveLength(2);
    expect(expandModelOptionsWithLibrary(stored.models, stored.library)[0].logo).toBe(PNG_B);
  });

  it('masks the logo library only for admin responses', () => {
    const config: AiConfig = {
      ...EMPTY_AI_CONFIG,
      models: [{ id: 'a', displayName: 'A', logo: PNG_A, logoId: 'claude' }],
      logoLibrary: [{ id: 'claude', name: 'Claude', logo: PNG_A }],
    };
    expect(maskAiConfig(config).logoLibrary).toBeUndefined();
    expect(
      maskAiConfig(config, { includeEndpointUrl: true, includeLogoLibrary: true }).logoLibrary
    ).toHaveLength(1);
    const merged = mergeAiConfigSecrets(
      { models: config.models },
      { ...EMPTY_AI_CONFIG, models: [] }
    );
    expect(merged.models?.[0]).toMatchObject({ id: 'a', logo: PNG_A, logoId: 'claude' });
  });
});
