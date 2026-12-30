import type { AiModelLogo, AiModelOption } from './types';
import { isValidModelLogoDataUrl } from './modelLogo';
import { sanitizeModelOptions } from './modelOptions';

export const MAX_LOGO_LIBRARY = 500;

const LOGO_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Stored form of a model option: references the library instead of embedding the image. */
export interface StoredAiModelOption {
  id: string;
  displayName: string;
  logoId?: string;
  disabled?: boolean;
}

export function makeLogoId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `logo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Validate and dedupe logo library entries by id and image content. */
export function sanitizeLogoLibrary(input: unknown): AiModelLogo[] {
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const out: AiModelLogo[] = [];
  const seenIds = new Set<string>();
  const seenLogos = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { id?: unknown; name?: unknown; logo?: unknown; createdAt?: unknown };
    const logo = typeof rec.logo === 'string' ? rec.logo.trim() : '';
    if (!logo || !isValidModelLogoDataUrl(logo) || seenLogos.has(logo)) continue;
    let id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id || !LOGO_ID_RE.test(id) || seenIds.has(id)) {
      do {
        id = makeLogoId();
      } while (seenIds.has(id));
    }
    const name =
      (typeof rec.name === 'string' ? rec.name.trim().slice(0, 80) : '') || 'Logo';
    const createdAt =
      typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
        ? rec.createdAt
        : Date.now();
    seenIds.add(id);
    seenLogos.add(logo);
    out.push({ id, name, logo, createdAt });
    if (out.length >= MAX_LOGO_LIBRARY) break;
  }
  return out;
}

/** Resolve each model option's logo from the library (falling back to legacy inline logos). */
export function expandModelOptionsWithLibrary(
  input: unknown,
  libraryInput: unknown
): AiModelOption[] {
  const library = sanitizeLogoLibrary(libraryInput);
  const byId = new Map(library.map((entry) => [entry.id, entry.logo]));
  return sanitizeModelOptions(input).map((model) => {
    const libraryLogo = model.logoId ? byId.get(model.logoId) : '';
    const logo = libraryLogo || model.logo || '';
    const option: AiModelOption = { id: model.id, displayName: model.displayName || '', logo };
    if (model.logoId) option.logoId = model.logoId;
    if (model.disabled) option.disabled = true;
    return option;
  });
}

/**
 * Convert model options to their compact stored form: logos are deduplicated
 * into the shared library and each model keeps only a logoId reference. New
 * inline data URLs (including legacy logos being saved for the first time) are
 * added to the library automatically.
 */
export function normalizeModelOptionsForStorage(
  input: unknown,
  libraryInput: unknown
): { models: StoredAiModelOption[]; library: AiModelLogo[] } {
  const library = sanitizeLogoLibrary(libraryInput);
  const byId = new Map(library.map((entry) => [entry.id, entry]));
  const byLogo = new Map(library.map((entry) => [entry.logo, entry]));
  const models: StoredAiModelOption[] = [];

  for (const model of sanitizeModelOptions(input)) {
    let entry = model.logoId ? byId.get(model.logoId) : undefined;
    const inlineLogo = (model.logo || '').trim();
    // If the model carries a different inline image than the referenced entry,
    // prefer the inline image (it was explicitly changed in the editor).
    if (entry && inlineLogo && entry.logo !== inlineLogo) entry = undefined;
    if (!entry && inlineLogo && isValidModelLogoDataUrl(inlineLogo)) {
      entry = byLogo.get(inlineLogo);
      if (!entry && library.length < MAX_LOGO_LIBRARY) {
        let id = makeLogoId();
        while (byId.has(id)) id = makeLogoId();
        entry = {
          id,
          name: (model.displayName || model.id || 'Logo').trim().slice(0, 80) || 'Logo',
          logo: inlineLogo,
          createdAt: Date.now(),
        };
        library.push(entry);
        byId.set(id, entry);
        byLogo.set(inlineLogo, entry);
      }
    }
    const stored: StoredAiModelOption = {
      id: model.id,
      displayName: model.displayName || '',
    };
    if (entry) stored.logoId = entry.id;
    if (model.disabled) stored.disabled = true;
    models.push(stored);
  }

  return { models, library };
}

/** Resolve the active model's logo from an expanded model list. */
export function activeModelLogo(
  models: readonly AiModelOption[],
  modelId: string | null | undefined
): string {
  if (models.length === 0) return '';
  const active = models.find((m) => m.id === (modelId || '')) ?? models[0];
  return active?.logo || '';
}
