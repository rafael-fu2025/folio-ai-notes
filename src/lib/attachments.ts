export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_ATTACHMENT_MIME: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
]);

export const ALLOWED_ATTACHMENT_MIME_RE =
  /^(?:image\/(?:png|jpeg|webp|gif)|application\/(?:pdf|json)|text\/(?:plain|markdown|csv))$/;

const INLINE_SAFE_MIME: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const EXTENSION_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
};

const BLOCKED_EXTENSIONS: ReadonlySet<string> = new Set([
  'svg',
  'svgz',
  'html',
  'htm',
  'xhtml',
  'xht',
  'xml',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
]);

const MIME_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'text/x-markdown': 'text/markdown',
  'application/x-pdf': 'application/pdf',
  'text/json': 'application/json',
};

/**
 * Remove path components and control characters from a user-supplied filename.
 * Falls back to 'attachment' and caps length at 200 chars.
 */
export function sanitizeFilename(name: unknown): string {
  const raw = typeof name === 'string' ? name : '';
  const base = raw.split(/[\\/]/).pop() || '';
  // eslint-disable-next-line no-control-regex
  let clean = base.replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim();
  clean = clean.replace(/^["']+|["']+$/g, '').trim();
  if (!clean || clean === '.' || clean === '..') return 'attachment';
  if (clean.length > 200) {
    clean = clean.slice(0, 200).trim();
  }
  return clean || 'attachment';
}

function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0 || idx === filename.length - 1) return '';
  return filename.slice(idx + 1).toLowerCase();
}

function normalizeMime(raw: string | null | undefined): string {
  if (!raw) return '';
  const base = raw.split(';')[0].trim().toLowerCase();
  return MIME_ALIASES[base] || base;
}

/**
 * Resolve the canonical MIME type for an upload, or null if it is not allowed.
 * Explicit allowed MIME types win; generic/empty MIME falls back to extension.
 * SVG/HTML/JS/unknown types are always rejected.
 */
export function detectAllowedMime(
  mime: string | null | undefined,
  filename: string
): string | null {
  const ext = getExtension(sanitizeFilename(filename));
  if (ext && BLOCKED_EXTENSIONS.has(ext)) return null;

  const normalized = normalizeMime(mime);
  if (normalized && normalized !== 'application/octet-stream') {
    if (ALLOWED_ATTACHMENT_MIME.has(normalized) && ALLOWED_ATTACHMENT_MIME_RE.test(normalized)) {
      return normalized;
    }
    return null;
  }

  if (ext && EXTENSION_MIME[ext]) return EXTENSION_MIME[ext];
  return null;
}

export function isSafeInlineMime(mime: string | null | undefined): boolean {
  return INLINE_SAFE_MIME.has(normalizeMime(mime));
}
