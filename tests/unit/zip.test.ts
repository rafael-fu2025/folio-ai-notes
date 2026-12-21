import { describe, expect, it } from 'vitest';
import { createZipBuffer, safeSlug, unzipEntries } from '@/lib/zip';
import {
  detectAllowedMime,
  isSafeInlineMime,
  sanitizeFilename,
} from '@/lib/attachments';

describe('safeSlug', () => {
  it('keeps unicode letters, numbers, spaces, underscores and hyphens', () => {
    expect(safeSlug('My Note_2024-01')).toBe('My Note_2024-01');
    expect(safeSlug('Café Notes')).toBe('Café Notes');
    expect(safeSlug('日本語のノート')).toBe('日本語のノート');
  });

  it('replaces path separators and dangerous characters', () => {
    expect(safeSlug('../../etc/passwd')).not.toContain('/');
    expect(safeSlug('..\\..\\windows\\system32')).not.toContain('\\');
    expect(safeSlug('a<b>c:d"e|f?g*h')).not.toMatch(/[<>:"/\\|?*]/);
    expect(safeSlug('../secret')).toBe('secret');
  });

  it('falls back for empty and traversal-only names', () => {
    expect(safeSlug('')).toBe('Untitled');
    expect(safeSlug('   ')).toBe('Untitled');
    expect(safeSlug('...')).toBe('Untitled');
    expect(safeSlug('.')).toBe('Untitled');
    expect(safeSlug('..')).toBe('Untitled');
    expect(safeSlug('///')).toBe('Untitled');
  });

  it('caps length at 80 characters', () => {
    const slug = safeSlug('a'.repeat(200));
    expect(slug.length).toBe(80);
  });

  it('strips leading/trailing dots and spaces', () => {
    expect(safeSlug('  .hidden.  ')).toBe('hidden');
    expect(safeSlug('.note.')).toBe('note');
  });
});

describe('zip roundtrip', () => {
  it('creates a zip that unzipEntries can read back', () => {
    const entries = [
      { name: 'notes/Unfiled/My Note.md', content: '# Hello\n\nBody text.' },
      { name: 'workspace.json', content: JSON.stringify({ ok: true }) },
      { name: 'binary.bin', content: Buffer.from([1, 2, 3, 255]) },
    ];
    const buf = createZipBuffer(entries);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(0);

    const extracted = unzipEntries(buf);
    const byName = new Map(extracted.map((e) => [e.name, e.data]));
    expect(byName.get('notes/Unfiled/My Note.md')?.toString('utf8')).toBe('# Hello\n\nBody text.');
    expect(byName.get('workspace.json')?.toString('utf8')).toBe(JSON.stringify({ ok: true }));
    expect(Array.from(byName.get('binary.bin') || [])).toEqual([1, 2, 3, 255]);
  });

  it('handles empty archives and leading slash names', () => {
    expect(unzipEntries(createZipBuffer([]))).toEqual([]);
    const extracted = unzipEntries(createZipBuffer([{ name: '/a.txt', content: 'x' }]));
    expect(extracted.map((e) => e.name)).toEqual(['a.txt']);
  });
});

describe('attachment helpers', () => {
  it('allows known safe MIME types and extensions', () => {
    expect(detectAllowedMime('image/png', 'pic.png')).toBe('image/png');
    expect(detectAllowedMime('image/jpg', 'pic.jpg')).toBe('image/jpeg');
    expect(detectAllowedMime('application/pdf', 'doc.pdf')).toBe('application/pdf');
    expect(detectAllowedMime('text/plain', 'notes.txt')).toBe('text/plain');
    expect(detectAllowedMime('text/markdown', 'readme.md')).toBe('text/markdown');
    expect(detectAllowedMime('text/csv', 'data.csv')).toBe('text/csv');
    expect(detectAllowedMime('application/json', 'data.json')).toBe('application/json');
    expect(detectAllowedMime('', 'data.csv')).toBe('text/csv');
    expect(detectAllowedMime('application/octet-stream', 'pic.webp')).toBe('image/webp');
  });

  it('rejects svg, html, js and unknown types', () => {
    expect(detectAllowedMime('image/svg+xml', 'evil.svg')).toBeNull();
    expect(detectAllowedMime('text/html', 'evil.html')).toBeNull();
    expect(detectAllowedMime('application/javascript', 'evil.js')).toBeNull();
    expect(detectAllowedMime('', 'evil.svg')).toBeNull();
    expect(detectAllowedMime('text/html', 'pic.png')).toBeNull();
    expect(detectAllowedMime('application/octet-stream', 'file.exe')).toBeNull();
    expect(detectAllowedMime('', 'noext')).toBeNull();
  });

  it('marks only raster images as safe inline', () => {
    expect(isSafeInlineMime('image/png')).toBe(true);
    expect(isSafeInlineMime('image/jpeg')).toBe(true);
    expect(isSafeInlineMime('image/webp')).toBe(true);
    expect(isSafeInlineMime('image/gif')).toBe(true);
    expect(isSafeInlineMime('image/svg+xml')).toBe(false);
    expect(isSafeInlineMime('application/pdf')).toBe(false);
    expect(isSafeInlineMime('text/html')).toBe(false);
    expect(isSafeInlineMime('')).toBe(false);
  });

  it('sanitizes filenames', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\x\\pic.png')).toBe('pic.png');
    expect(sanitizeFilename('a\u0000b\u001fc.png')).toBe('abc.png');
    expect(sanitizeFilename('')).toBe('attachment');
    expect(sanitizeFilename('..')).toBe('attachment');
    expect(sanitizeFilename('x'.repeat(300)).length).toBe(200);
  });
});
