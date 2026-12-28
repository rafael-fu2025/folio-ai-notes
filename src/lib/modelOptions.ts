import type { AiConfig, AiModelOption } from './types';
import { isValidModelLogoDataUrl } from './modelLogo';

export const MAX_MODEL_OPTIONS = 50;

/**
 * Normalize a stored/requested model list. Accepts an array (or JSON string
 * from Postgres/draft data), dedupes by id, bounds lengths and drops invalid
 * logo data URLs.
 */
export function sanitizeModelOptions(input: unknown): AiModelOption[] {
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const out: AiModelOption[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { id?: unknown; displayName?: unknown; logo?: unknown; logoId?: unknown };
    const id = typeof rec.id === 'string' ? rec.id.trim().slice(0, 200) : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName =
      typeof rec.displayName === 'string' ? rec.displayName.trim().slice(0, 120) : '';
    const logoRaw = typeof rec.logo === 'string' ? rec.logo.trim() : '';
    const logo = logoRaw && isValidModelLogoDataUrl(logoRaw) ? logoRaw : '';
    const logoIdRaw = typeof rec.logoId === 'string' ? rec.logoId.trim() : '';
    const logoId = /^[A-Za-z0-9_-]{1,64}$/.test(logoIdRaw) ? logoIdRaw : '';
    const option: AiModelOption = { id, displayName, logo };
    if (logoId) option.logoId = logoId;
    out.push(option);
    if (out.length >= MAX_MODEL_OPTIONS) break;
  }
  return out;
}

type ModelConfigLike = Pick<
  AiConfig,
  'model' | 'modelDisplayName' | 'modelLogo' | 'models'
>;

/** All selectable models for a config, falling back to the legacy single model. */
export function getAvailableModelOptions(
  config: ModelConfigLike | null | undefined
): AiModelOption[] {
  if (!config) return [];
  const list = sanitizeModelOptions(config.models);
  if (list.length > 0) return list;
  const id = (config.model || '').trim();
  if (!id) return [];
  const logo =
    config.modelLogo && isValidModelLogoDataUrl(config.modelLogo) ? config.modelLogo : '';
  return [
    {
      id,
      displayName: (config.modelDisplayName || '').trim().slice(0, 120),
      logo,
    },
  ];
}

/** Resolve the active model option (requested id -> default -> first available). */
export function resolveModelSelection(
  config: ModelConfigLike | null | undefined,
  modelId?: string | null
): AiModelOption | null {
  const options = getAvailableModelOptions(config);
  if (options.length === 0) return null;
  const requested = (modelId || '').trim();
  if (requested) {
    const match = options.find((m) => m.id === requested);
    if (match) return match;
  }
  const configured = (config?.model || '').trim();
  return options.find((m) => m.id === configured) ?? options[0];
}

/**
 * Apply an optional client-requested model id if it belongs to the provider's
 * configured model list. Unknown ids are ignored (default model is used).
 */
export function applyRequestedModel(config: AiConfig, requestedModel?: string | null): AiConfig {
  const requested = (requestedModel || '').trim();
  if (!requested) return config;
  const options = getAvailableModelOptions(config);
  const match = options.find((m) => m.id === requested);
  if (!match) return config;
  return {
    ...config,
    model: match.id,
    modelDisplayName: match.displayName || '',
    modelLogo: match.logo || '',
    models: options,
  };
}

/** Move one model option to another position, preserving every other item's order. */
export function moveModelOption(
  models: readonly AiModelOption[],
  from: number,
  to: number
): AiModelOption[] {
  const next = models.slice();
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= next.length ||
    to >= next.length
  ) {
    return next;
  }
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * Human-friendly name for one configured model option. NEVER returns the raw
 * model id: falls back to "Model N" (its 1-based position in the list).
 */
export function modelOptionLabel(option: Pick<AiModelOption, 'displayName'>, index: number): string {
  const name = (option.displayName || '').trim();
  return name || `Model ${index + 1}`;
}

/**
 * Human-friendly name for the active model, looked up by id among the
 * configured options. NEVER returns the raw model id: falls back to
 * "Model N" or, when the id is not in the list, `fallback`.
 */
export function modelDisplayLabel(
  options: readonly AiModelOption[],
  modelId: string | null | undefined,
  fallback = 'Default model'
): string {
  const id = (modelId || '').trim();
  const idx = options.findIndex((o) => o.id === id);
  if (idx >= 0) return modelOptionLabel(options[idx], idx);
  return fallback;
}
