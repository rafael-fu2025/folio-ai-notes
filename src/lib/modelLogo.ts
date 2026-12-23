/** Constraints for an admin-uploaded AI model logo (stored as a data URL). */
export const MODEL_LOGO_MAX_BYTES = 512 * 1024;
export const MODEL_LOGO_MAX_DATA_URL_CHARS = 1_500_000;
export const MODEL_LOGO_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

const MODEL_LOGO_PREFIX_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,/i;

/** Strictly validate an uploaded logo data URL (raster images only, no SVG). */
export function isValidModelLogoDataUrl(value: string): boolean {
  const clean = (value || '').trim();
  if (!clean || clean.length > MODEL_LOGO_MAX_DATA_URL_CHARS) return false;
  if (!MODEL_LOGO_PREFIX_RE.test(clean)) return false;
  const comma = clean.indexOf(',');
  const payload = clean.slice(comma + 1);
  return payload.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(payload);
}
