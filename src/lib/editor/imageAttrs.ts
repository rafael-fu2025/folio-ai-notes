/**
 * Image presentation helpers shared by the editor node, the Markdown
 * serializer/parser and the read-only renderers (share page, version preview).
 *
 * Notes keep Markdown as the storage format. Images stay plain Markdown
 * (`![alt](src "caption")`) until the user changes their presentation:
 * - a link wraps the image: `[![alt](src)](href)`
 * - a custom width or alignment is stored as an HTML `<img>` tag with `width`
 *   and `data-align` attributes (optionally wrapped in `<a href>`).
 */

export type ImageAlign = 'left' | 'center' | 'right';

export interface NoteImageAttrs {
  src: string;
  alt: string;
  title: string | null;
  width: string | null;
  height: string | null;
  align: ImageAlign | null;
  link: string | null;
}

export interface ImageWidthPreset {
  id: string;
  label: string;
  value: string | null;
}

export const IMAGE_WIDTH_PRESETS: ImageWidthPreset[] = [
  { id: 'small', label: 'Small (25%)', value: '25%' },
  { id: 'medium', label: 'Medium (50%)', value: '50%' },
  { id: 'large', label: 'Large (75%)', value: '75%' },
  { id: 'full', label: 'Full width', value: '100%' },
  { id: 'original', label: 'Original size', value: null },
];

export const IMAGE_ALIGNS: Array<{ value: ImageAlign; label: string }> = [
  { value: 'left', label: 'Align left' },
  { value: 'center', label: 'Align center' },
  { value: 'right', label: 'Align right' },
];

export const MIN_IMAGE_WIDTH_PX = 40;
export const MAX_IMAGE_WIDTH_PX = 4000;
export const MIN_IMAGE_WIDTH_PERCENT = 5;
export const MAX_IMAGE_WIDTH_PERCENT = 100;

/**
 * Normalize an image width into either a percentage (`"50%"`) or a pixel
 * number (`"320"`). Returns null for empty/auto/invalid values.
 */
export function normalizeImageWidth(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    const px = Math.round(Math.min(MAX_IMAGE_WIDTH_PX, Math.max(MIN_IMAGE_WIDTH_PX, value)));
    return String(px);
  }
  const raw = String(value).trim().toLowerCase();
  if (!raw || raw === 'auto' || raw === 'none' || raw === 'initial') return null;
  const percent = /^(\d+(?:\.\d+)?)\s*%$/.exec(raw);
  if (percent) {
    const n = Number(percent[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    const clamped = Math.min(MAX_IMAGE_WIDTH_PERCENT, Math.max(MIN_IMAGE_WIDTH_PERCENT, Math.round(n)));
    return `${clamped}%`;
  }
  const pixels = /^(\d+(?:\.\d+)?)\s*(?:px)?$/.exec(raw);
  if (pixels) {
    const n = Number(pixels[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    const clamped = Math.min(MAX_IMAGE_WIDTH_PX, Math.max(MIN_IMAGE_WIDTH_PX, Math.round(n)));
    return String(clamped);
  }
  return null;
}

/** CSS width value for a stored width attribute, or null for natural size. */
export function imageWidthCss(width: unknown): string | null {
  const normalized = normalizeImageWidth(width);
  if (!normalized) return null;
  return normalized.endsWith('%') ? normalized : `${normalized}px`;
}

/** Human label for the current width (used in toolbars/menus). */
export function imageWidthLabel(width: unknown): string {
  const normalized = normalizeImageWidth(width);
  if (!normalized) return 'Original size';
  return normalized.endsWith('%') ? normalized : `${normalized}px`;
}

export function normalizeImageAlign(value: unknown): ImageAlign | null {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'left' || raw === 'center' || raw === 'right') return raw;
  return null;
}

export function normalizeImageHeight(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return String(Math.round(value));
  }
  const raw = String(value).trim().toLowerCase();
  const percent = /^(\d+(?:\.\d+)?)\s*%$/.exec(raw);
  if (percent) return `${Math.round(Number(percent[1]))}%`;
  const pixels = /^(\d+(?:\.\d+)?)\s*px?$/.exec(raw) || /^(\d+(?:\.\d+)?)$/.exec(raw);
  if (pixels) {
    const n = Math.round(Number(pixels[1]));
    return n > 0 ? String(n) : null;
  }
  return null;
}

export function imageHeightCss(height: unknown): string | null {
  if (height === null || height === undefined) return null;
  const raw = String(height).trim();
  if (!raw) return null;
  if (raw.endsWith('%')) return raw;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? `${n}px` : null;
}

/** Only same-origin paths and http(s) URLs may be used as image sources. */
export function isSafeImageSrc(value: unknown): boolean {
  const raw = String(value ?? '').trim();
  if (!raw) return false;
  if (raw.startsWith('/') && !raw.startsWith('//')) return true;
  return /^https?:\/\//i.test(raw);
}

const ALLOWED_LINK_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);

/**
 * Normalize a user-entered image link. Rejects active-content schemes
 * (javascript:, data:, vbscript:, …); bare domains get an https:// prefix.
 */
export function normalizeImageLink(value: unknown): string | null {
  let raw = String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  if (!raw) return null;
  // Separate control characters that could hide a scheme (e.g. "java\nscript:").
  raw = raw.replace(/\s+/g, ' ');
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(raw.replace(/\s+/g, ''));
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (!ALLOWED_LINK_SCHEMES.has(scheme)) return null;
    if (/\s/.test(raw)) return null;
    return raw;
  }
  if (raw.startsWith('/') || raw.startsWith('#') || raw.startsWith('./') || raw.startsWith('../')) {
    return raw.replace(/\s/g, '%20');
  }
  if (raw.startsWith('//')) return `https:${raw}`;
  if (/\s/.test(raw)) return null;
  return `https://${raw}`;
}

export function escapeHtmlAttr(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function decodeHtmlAttr(value: string): string {
  return String(value)
    .replace(/&quot;/g, '"')
    .replace(/&#0*34;/g, '"')
    .replace(/&#x0*22;/gi, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&#x0*27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Parse `name="value"` / `name='value'` attributes from an HTML tag body. */
export function parseHtmlAttributes(input: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(input)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] !== undefined ? match[2] : match[3] ?? '';
    attrs[name] = decodeHtmlAttr(value);
  }
  return attrs;
}

function widthFromStyle(style: string | undefined): string | null {
  if (!style) return null;
  const match = /(?:^|;)\s*width\s*:\s*([^;]+)/i.exec(style);
  return match ? normalizeImageWidth(match[1]) : null;
}

/** Build image attrs from an `<img>` tag attribute string plus optional link href. */
export function imageAttrsFromHtmlAttributes(
  attrString: string,
  linkHref?: string | null
): NoteImageAttrs | null {
  const attrs = parseHtmlAttributes(attrString);
  const src = (attrs.src || '').trim();
  if (!src || !isSafeImageSrc(src)) return null;
  let link: string | null = null;
  if (linkHref) {
    const parsedLink = parseHtmlAttributes(linkHref);
    link = normalizeImageLink(parsedLink.href || '');
  } else if (attrs.href) {
    link = normalizeImageLink(attrs.href);
  }
  return {
    src,
    alt: attrs.alt ?? '',
    title: attrs.title ? attrs.title : null,
    width: normalizeImageWidth(attrs.width) ?? widthFromStyle(attrs.style),
    height: normalizeImageHeight(attrs.height),
    align: normalizeImageAlign(attrs['data-align'] ?? attrs.align),
    link,
  };
}

/** Parse a complete `<img …>` or `<a …><img …></a>` HTML string. */
export function parseImageHtmlElement(raw: string): NoteImageAttrs | null {
  const text = raw.trim();
  const linked = /^<a\b([^>]*?)>\s*<img\b([^>]*?)\/?>\s*<\/a>$/i.exec(text);
  if (linked) {
    return imageAttrsFromHtmlAttributes(linked[2], linked[1]);
  }
  const single = /^<img\b([^>]*?)\/?>$/i.exec(text);
  if (single) {
    return imageAttrsFromHtmlAttributes(single[1]);
  }
  return null;
}

/**
 * Serialize image attrs back to the stored Markdown form.
 * Plain images and linked images use Markdown; resized/aligned images use a
 * single safe HTML `<img>` tag (wrapped in `<a>` when linked).
 */
export function serializeImageMarkdown(attrs: NoteImageAttrs): string {
  const src = attrs.src ?? '';
  const alt = attrs.alt ?? '';
  const title = attrs.title ?? '';
  const width = normalizeImageWidth(attrs.width);
  const align = normalizeImageAlign(attrs.align);
  const link = attrs.link ? normalizeImageLink(attrs.link) : null;
  if (!width && !align) {
    const escapedTitle = title ? title.replace(/["\\]/g, '\\$&') : '';
    const imageMd = `![${alt}](${src}${escapedTitle ? ` "${escapedTitle}"` : ''})`;
    return link ? `[${imageMd}](${link})` : imageMd;
  }
  const parts: string[] = [`src="${escapeHtmlAttr(src)}"`, `alt="${escapeHtmlAttr(alt)}"`];
  if (title) parts.push(`title="${escapeHtmlAttr(title)}"`);
  const height = normalizeImageHeight(attrs.height);
  if (width) parts.push(`width="${escapeHtmlAttr(width)}"`);
  if (height) parts.push(`height="${escapeHtmlAttr(height)}"`);
  if (align) parts.push(`data-align="${align}"`);
  const imgTag = `<img ${parts.join(' ')} />`;
  return link ? `<a href="${escapeHtmlAttr(link)}">${imgTag}</a>` : imgTag;
}

/** Image attrs from a TipTap/ProseMirror image node (missing fields filled safely). */
export function imageAttrsFromNodeAttrs(raw: Record<string, unknown> | null | undefined): NoteImageAttrs {
  const attrs = raw ?? {};
  return {
    src: typeof attrs.src === 'string' ? attrs.src : '',
    alt: typeof attrs.alt === 'string' ? attrs.alt : '',
    title: typeof attrs.title === 'string' && attrs.title ? attrs.title : null,
    width: normalizeImageWidth(attrs.width),
    height: normalizeImageHeight(attrs.height),
    align: normalizeImageAlign(attrs.align),
    link: attrs.link ? normalizeImageLink(attrs.link) : null,
  };
}
