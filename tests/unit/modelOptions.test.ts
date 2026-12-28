import { describe, expect, it } from 'vitest';
import {
  MAX_MODEL_OPTIONS,
  applyRequestedModel,
  getAvailableModelOptions,
  modelDisplayLabel,
  modelOptionLabel,
  moveModelOption,
  resolveModelSelection,
  sanitizeModelOptions,
} from '@/lib/modelOptions';
import { maskAiConfig, mergeAiConfigSecrets } from '@/lib/aiConfigMask';
import { aiConfigSchema, aiChatSchema } from '@/lib/validation';
import { EMPTY_AI_CONFIG, type AiConfig } from '@/lib/types';

const PNG_LOGO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

describe('model options helpers', () => {
  it('sanitizes arrays and JSON strings, deduping ids and dropping invalid logos', () => {
    const raw = [
      { id: ' gpt-4o ', displayName: ' GPT-4o ', logo: PNG_LOGO },
      { id: 'gpt-4o', displayName: 'duplicate' },
      { id: 'claude', displayName: 'Claude', logo: 'https://example.com/logo.png' },
      { id: '' },
      null,
      { id: 'gemini' },
    ];
    expect(sanitizeModelOptions(raw)).toEqual([
      { id: 'gpt-4o', displayName: 'GPT-4o', logo: PNG_LOGO },
      { id: 'claude', displayName: 'Claude', logo: '' },
      { id: 'gemini', displayName: '', logo: '' },
    ]);
    expect(sanitizeModelOptions(JSON.stringify(raw))).toHaveLength(3);
    expect(sanitizeModelOptions('not json')).toEqual([]);
    expect(sanitizeModelOptions(undefined)).toEqual([]);
  });

  it('bounds the number of selected models', () => {
    const many = Array.from({ length: MAX_MODEL_OPTIONS + 5 }, (_, i) => ({ id: `m${i}` }));
    expect(sanitizeModelOptions(many)).toHaveLength(MAX_MODEL_OPTIONS);
  });

  it('falls back to the legacy single model when models is empty', () => {
    expect(
      getAvailableModelOptions({
        model: 'legacy-model',
        modelDisplayName: 'Legacy',
        modelLogo: PNG_LOGO,
        models: [],
      })
    ).toEqual([{ id: 'legacy-model', displayName: 'Legacy', logo: PNG_LOGO }]);
    expect(getAvailableModelOptions({ model: '', models: [] })).toEqual([]);
  });

  it('resolves requested model, then configured default, then first option', () => {
    const config: AiConfig = {
      ...EMPTY_AI_CONFIG,
      model: 'b',
      models: [
        { id: 'a', displayName: 'A', logo: '' },
        { id: 'b', displayName: 'B', logo: '' },
      ],
    };
    expect(resolveModelSelection(config, 'a')?.id).toBe('a');
    expect(resolveModelSelection(config, 'unknown')?.id).toBe('b');
    expect(resolveModelSelection({ ...config, model: 'missing' }, '')?.id).toBe('a');
    expect(
      resolveModelSelection({ ...EMPTY_AI_CONFIG, model: '', models: [] })
    ).toBeNull();
  });

  it('applies only models configured for the provider and ignores unknown ids', () => {
    const config: AiConfig = {
      ...EMPTY_AI_CONFIG,
      model: 'a',
      modelDisplayName: 'A',
      modelLogo: '',
      models: [
        { id: 'a', displayName: 'A', logo: '' },
        { id: 'b', displayName: 'Bee', logo: PNG_LOGO },
      ],
    };
    const switched = applyRequestedModel(config, 'b');
    expect(switched.model).toBe('b');
    expect(switched.modelDisplayName).toBe('Bee');
    expect(switched.modelLogo).toBe(PNG_LOGO);
    expect(applyRequestedModel(config, 'not-allowed').model).toBe('a');
    expect(applyRequestedModel(config, undefined).model).toBe('a');
  });

  it('reorders model options without mutating the input', () => {
    const models = [
      { id: 'a', displayName: 'A', logo: '' },
      { id: 'b', displayName: 'B', logo: '' },
      { id: 'c', displayName: 'C', logo: '' },
    ];
    expect(moveModelOption(models, 2, 0).map((m) => m.id)).toEqual(['c', 'a', 'b']);
    expect(moveModelOption(models, 0, 2).map((m) => m.id)).toEqual(['b', 'c', 'a']);
    expect(moveModelOption(models, 1, 1).map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(moveModelOption(models, -1, 1).map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(moveModelOption(models, 0, 9).map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(models.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('validates models in aiConfigSchema and optional model in chat schema', () => {
    expect(
      aiConfigSchema.safeParse({
        models: [{ id: 'gpt-4o', displayName: 'GPT-4o', logo: PNG_LOGO }],
      }).success
    ).toBe(true);
    expect(
      aiConfigSchema.safeParse({ models: [{ id: 'x', logo: 'https://bad/logo.png' }] }).success
    ).toBe(false);
    expect(aiChatSchema.safeParse({ question: 'hi', model: 'gpt-4o' }).success).toBe(true);
  });

  it('masks models and syncs active metadata during merge', () => {
    const config: AiConfig = {
      ...EMPTY_AI_CONFIG,
      model: 'a',
      models: [
        { id: 'a', displayName: 'A', logo: '' },
        { id: 'b', displayName: 'Bee', logo: PNG_LOGO },
      ],
    };
    expect(maskAiConfig(config).models).toEqual(config.models);
    const merged = mergeAiConfigSecrets(
      {
        model: 'b',
        models: [
          { id: 'a', displayName: 'A', logo: '' },
          { id: 'b', displayName: 'Bee', logo: PNG_LOGO },
        ],
      },
      EMPTY_AI_CONFIG
    );
    expect(merged.model).toBe('b');
    expect(merged.modelDisplayName).toBe('Bee');
    expect(merged.modelLogo).toBe(PNG_LOGO);
  });
});

describe('model display labels (never the raw model id)', () => {
  const options = [
    { id: 'cbai/deepseek-v4.1-flash', displayName: 'DeepSeek Flash', logo: '' },
    { id: 'anthropic/claude-sonnet-4', displayName: '', logo: '' },
  ];

  it('uses the display name when present and "Model N" otherwise', () => {
    expect(modelDisplayLabel(options, 'cbai/deepseek-v4.1-flash')).toBe('DeepSeek Flash');
    expect(modelDisplayLabel(options, 'anthropic/claude-sonnet-4')).toBe('Model 2');
    expect(modelOptionLabel(options[0], 0)).toBe('DeepSeek Flash');
    expect(modelOptionLabel(options[1], 1)).toBe('Model 2');
  });

  it('never returns the raw id, even for an unknown model', () => {
    expect(modelDisplayLabel(options, 'some/unknown-model')).toBe('Default model');
    expect(modelDisplayLabel(options, 'some/unknown-model', 'Fallback')).toBe('Fallback');
    expect(modelDisplayLabel([], 'x')).toBe('Default model');
    expect(modelDisplayLabel(options, '')).toBe('Default model');
    for (const id of ['cbai/deepseek-v4.1-flash', 'anthropic/claude-sonnet-4', 'unknown/id']) {
      expect(modelDisplayLabel(options, id)).not.toContain('/');
    }
  });
});
