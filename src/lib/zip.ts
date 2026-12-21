import { strToU8, unzipSync, zipSync } from 'fflate';

export interface ZipEntry {
  name: string;
  content: string | Buffer;
}

export interface UnzippedEntry {
  name: string;
  data: Buffer;
}

// Built via `new RegExp` so unicode property escapes work even when TS targets ES5.
const UNICODE_DISALLOWED = (() => {
  try {
    return new RegExp('[^\\p{L}\\p{N}\\s_-]+', 'gu');
  } catch {
    return /[^A-Za-z0-9\s_-]+/g;
  }
})();

/**
 * Sanitize a filename / folder component for use in exported ZIP paths.
 * - Keeps only unicode letters, numbers, spaces, underscores and hyphens.
 * - Strips leading/trailing dots and spaces.
 * - Replaces invalid characters with '-', collapses runs, max 80 chars.
 * - Never returns empty, '.', '..', or anything containing path separators.
 */
export function safeSlug(name: string): string {
  let slug = String(name ?? '').normalize('NFKC');

  // Replace control characters, path separators and dot-runs before slugifying.
  // eslint-disable-next-line no-control-regex
  slug = slug.replace(/[\u0000-\u001F\u007F]+/g, ' ');
  slug = slug.replace(/[\\/]+/g, '-');
  slug = slug.replace(/\.{2,}/g, '-');
  // Replace anything outside unicode letters/numbers/space/_/- with a hyphen.
  slug = slug.replace(UNICODE_DISALLOWED, '-');
  slug = slug.replace(/\s+/g, ' ');
  slug = slug.replace(/-+/g, '-');
  slug = slug.replace(/^[\s.-]+|[\s.-]+$/g, '');

  if (!slug || slug === '.' || slug === '..') return 'Untitled';

  slug = slug.slice(0, 80).replace(/^[\s.-]+|[\s.-]+$/g, '');
  if (!slug || slug === '.' || slug === '..') return 'Untitled';

  // Defensive: path separators and traversal segments can never survive.
  if (/[\\/]/.test(slug) || slug.indexOf('..') !== -1) return 'Untitled';

  return slug;
}

function toUint8Array(content: string | Buffer): Uint8Array {
  if (typeof content === 'string') return strToU8(content);
  return new Uint8Array(content);
}

export function createZipBuffer(entries: ZipEntry[]): Buffer {
  const archive: Record<string, Uint8Array> = {};
  for (const entry of entries) {
    const name = entry.name.replace(/^\/+/, '');
    if (!name) continue;
    archive[name] = toUint8Array(entry.content);
  }
  const zipped = zipSync(archive, { level: 6 });
  return Buffer.from(zipped);
}

export function unzipEntries(buffer: Buffer): UnzippedEntry[] {
  const files = unzipSync(new Uint8Array(buffer));
  return Object.keys(files).map((name) => ({
    name,
    data: Buffer.from(files[name]),
  }));
}
