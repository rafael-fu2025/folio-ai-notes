/**
 * Server-side text extraction for chat attachments.
 * Supports a wide range of formats; every parser is wrapped so an
 * unreadable file still uploads (with a binary/metadata summary).
 */
import { unzipSync } from 'fflate';
import type { ChatAttachmentKind } from '@/lib/chatAttachments';
import { classifyFile, getFileExtension, guessMimeType } from '@/lib/chatAttachments';

export interface ExtractedAttachment {
  kind: ChatAttachmentKind;
  mimeType: string;
  /** Extracted plain-text/Markdown representation (empty when none). */
  text: string;
  /** Short human-readable summary of what extraction produced. */
  note?: string;
}

/** Hard cap on extracted text kept in memory/database per attachment. */
export const MAX_EXTRACTED_CHARS = 2_000_000;
const MAX_BINARY_SCAN_BYTES = 20 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 200;
const MAX_ARCHIVE_TOTAL_BYTES = 50 * 1024 * 1024;

function clipText(text: string, limit = MAX_EXTRACTED_CHARS): string {
  const clean = text.replace(/\u0000/g, '').trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit)}\n\n[truncated ${clean.length - limit} chars]`;
}

function decodeUtf8(buffer: Buffer): string {
  const text = buffer.toString('utf8');
  if (!text.includes('\uFFFD')) return text;
  // Try latin-1 fallback for legacy text files that are not valid UTF-8.
  return buffer.toString('latin1');
}

function looksBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  let control = 0;
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i];
    if (b === 0) return true;
    if (b < 8 || (b > 13 && b < 32)) control += 1;
  }
  return sample.length > 0 && control / sample.length > 0.3;
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<\/(p|div|section|article|header|footer|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

async function extractPdf(buffer: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const result = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(result.text) ? result.text : [String(result.text || '')];
  return pages
    .map((page, idx) => (page && page.trim() ? `--- Page ${idx + 1} ---\n${page.trim()}` : ''))
    .filter(Boolean)
    .join('\n\n');
}

async function extractDocx(buffer: Buffer): Promise<string> {
  const mammothMod = await import('mammoth');
  const mammoth = (mammothMod as unknown as { default?: typeof mammothMod }).default ?? mammothMod;
  const result = await mammoth.extractRawText({ buffer });
  return result.value || '';
}

async function extractSpreadsheet(buffer: Buffer): Promise<string> {
  const xlsxMod = await import('xlsx');
  const XLSX = (xlsxMod as unknown as { default?: typeof xlsxMod }).default ?? xlsxMod;
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const parts: string[] = [];
  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    if (!sheet) continue;
    const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
    if (csv && csv.trim()) {
      parts.push(`## Sheet: ${sheetName}\n${csv.trim()}`);
    }
  }
  return parts.join('\n\n');
}

function extractPptx(buffer: Buffer): string {
  const files = unzipSync(new Uint8Array(buffer));
  const slideNames = Object.keys(files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml$/i)?.[1] || 0);
      const nb = Number(b.match(/slide(\d+)\.xml$/i)?.[1] || 0);
      return na - nb;
    });
  const parts: string[] = [];
  for (const name of slideNames) {
    const xml = Buffer.from(files[name]).toString('utf8');
    const texts: string[] = [];
    const re = /<a:t>([\s\S]*?)<\/a:t>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) !== null) {
      const value = m[1]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .trim();
      if (value) texts.push(value);
    }
    if (texts.length) {
      const num = name.match(/slide(\d+)\.xml$/i)?.[1] || '?';
      parts.push(`--- Slide ${num} ---\n${texts.join('\n')}`);
    }
  }
  return parts.join('\n\n');
}

function extractOdt(buffer: Buffer): string {
  const files = unzipSync(new Uint8Array(buffer));
  const content = files['content.xml'];
  if (!content) return '';
  const xml = Buffer.from(content).toString('utf8');
  const texts: string[] = [];
  const re = /<text:(p|h)[^>]*>([\s\S]*?)<\/text:\1>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const value = stripHtml(m[2]).trim();
    if (value) texts.push(value);
  }
  return texts.join('\n');
}

function extractEpub(buffer: Buffer): string {
  const files = unzipSync(new Uint8Array(buffer));
  const htmlNames = Object.keys(files)
    .filter((name) => /\.(x?html?|htm)$/i.test(name))
    .sort();
  const parts: string[] = [];
  for (const name of htmlNames.slice(0, MAX_ARCHIVE_ENTRIES)) {
    try {
      const html = Buffer.from(files[name]).toString('utf8');
      const text = stripHtml(html);
      if (text) parts.push(text);
    } catch {
      // ignore unreadable entries
    }
  }
  return parts.join('\n\n');
}

function extractZip(buffer: Buffer): string {
  const files = unzipSync(new Uint8Array(buffer));
  const names = Object.keys(files).sort();
  const lines: string[] = [`Archive contents (${names.length} entries):`];
  let total = 0;
  for (const name of names.slice(0, MAX_ARCHIVE_ENTRIES)) {
    const data = files[name];
    if (!data) continue;
    if (total + data.byteLength > MAX_ARCHIVE_TOTAL_BYTES) {
      lines.push(`- ${name} (skipped: archive too large)`);
      continue;
    }
    total += data.byteLength;
    const base = name.split('/').pop() || name;
    const ext = getFileExtension(base);
    const readable =
      ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'yaml', 'yml', 'log', 'html', 'htm', 'css', 'js', 'ts', 'tsx', 'jsx', 'py', 'sql', 'sh'].includes(ext) ||
      !looksBinary(Buffer.from(data));
    if (readable && data.byteLength <= 512 * 1024) {
      const text = clipText(decodeUtf8(Buffer.from(data)), 40_000);
      if (text) lines.push(`\n### ${name}\n${text}`);
    } else {
      lines.push(`- ${name} (${data.byteLength} bytes)`);
    }
  }
  if (names.length > MAX_ARCHIVE_ENTRIES) {
    lines.push(`\n[${names.length - MAX_ARCHIVE_ENTRIES} more entries not shown]`);
  }
  return lines.join('\n');
}

function extractRtf(buffer: Buffer): string {
  let rtf = buffer.toString('latin1');
  // Decode \'hh hex escapes first.
  rtf = rtf.replace(/\\'([0-9a-fA-F]{2})/g, (_m, hex: string) =>
    String.fromCharCode(parseInt(hex, 16))
  );
  // Drop optional destination groups (e.g. {\*\generator ...}) before stripping
  // control words; the outer document group must survive.
  rtf = rtf.replace(/\{\\\*[^{}]*\}/g, ' ');
  rtf = rtf
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\tab/g, '\t')
    .replace(/\\line/g, '\n')
    .replace(/\\[a-zA-Z]+-?\d* ?/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
  return rtf.trim();
}

function extractDocLegacy(buffer: Buffer): string {
  // Best-effort text recovery from legacy .doc binary containers.
  const latin = buffer.toString('latin1');
  const chunks = latin.match(/[\x20-\x7E\r\n\t]{20,}/g) || [];
  const text = chunks
    .map((c) => c.replace(/[\r\n]+/g, ' ').trim())
    .filter((c) => /[A-Za-z]{3,}/.test(c))
    .join('\n');
  return text;
}

function extractCsvLike(buffer: Buffer): string {
  const raw = decodeUtf8(buffer).replace(/^\uFEFF/, '');
  return raw;
}

function extractEml(buffer: Buffer): string {
  const raw = decodeUtf8(buffer);
  const [headers, ...rest] = raw.split(/\r?\n\r?\n/);
  const body = rest.join('\n\n');
  return `${headers}\n\n${body}`.trim();
}

function summarizeBinary(name: string, buffer: Buffer, mime: string): string {
  return `[Binary file: ${name} (${mime || 'application/octet-stream'}, ${buffer.length} bytes). No text could be extracted.]`;
}

/**
 * Extract readable text from an uploaded buffer. Never throws for an
 * individual parser failure; returns a fallback summary instead.
 */
export async function extractAttachmentContent(
  filename: string,
  buffer: Buffer,
  providedMime?: string | null
): Promise<ExtractedAttachment> {
  const mime = (providedMime || '').split(';')[0].trim().toLowerCase() || guessMimeType(filename);
  const kind = classifyFile(filename, mime);
  const ext = getFileExtension(filename);

  const safeRun = async (
    label: string,
    fn: () => Promise<string> | string
  ): Promise<{ text: string; note?: string }> => {
    try {
      const text = await fn();
      if (text && text.trim()) {
        return { text: clipText(text), note: label };
      }
      return { text: '', note: `${label} (no text found)` };
    } catch (err) {
      return {
        text: '',
        note: `${label} failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      };
    }
  };

  if (kind === 'image') {
    // Images are passed to vision-capable models as data URLs, not as text.
    return { kind, mimeType: mime, text: '', note: 'image (vision)' };
  }

  if (kind === 'pdf' || ext === 'pdf') {
    const res = await safeRun('pdf', () => extractPdf(buffer));
    return {
      kind,
      mimeType: mime,
      text: res.text || summarizeBinary(filename, buffer, mime),
      note: res.note,
    };
  }

  if (ext === 'docx') {
    const res = await safeRun('docx', () => extractDocx(buffer));
    return {
      kind,
      mimeType: mime,
      text: res.text || summarizeBinary(filename, buffer, mime),
      note: res.note,
    };
  }

  if (ext === 'doc') {
    const res = await safeRun('doc', () => extractDocLegacy(buffer));
    return {
      kind,
      mimeType: mime,
      text: res.text || summarizeBinary(filename, buffer, mime),
      note: res.note,
    };
  }

  if (kind === 'spreadsheet' || ['xls', 'xlsx', 'xlsm', 'ods'].includes(ext)) {
    const res = await safeRun('spreadsheet', () => extractSpreadsheet(buffer));
    return {
      kind,
      mimeType: mime,
      text: res.text || summarizeBinary(filename, buffer, mime),
      note: res.note,
    };
  }

  if (kind === 'presentation' || ['ppt', 'pptx', 'odp'].includes(ext)) {
    const res = await safeRun('presentation', () =>
      ext === 'pptx' || mime.includes('presentationml') || mime.includes('openxmlformats-officedocument.presentationml')
        ? extractPptx(buffer)
        : summarizeBinary(filename, buffer, mime)
    );
    return {
      kind,
      mimeType: mime,
      text: res.text || summarizeBinary(filename, buffer, mime),
      note: res.note,
    };
  }

  if (ext === 'odt' || mime === 'application/vnd.oasis.opendocument.text') {
    const res = await safeRun('odt', () => extractOdt(buffer));
    return {
      kind,
      mimeType: mime,
      text: res.text || summarizeBinary(filename, buffer, mime),
      note: res.note,
    };
  }

  if (ext === 'epub' || mime === 'application/epub+zip') {
    const res = await safeRun('epub', () => extractEpub(buffer));
    return {
      kind,
      mimeType: mime,
      text: res.text || summarizeBinary(filename, buffer, mime),
      note: res.note,
    };
  }

  if (ext === 'rtf' || mime === 'application/rtf') {
    const res = await safeRun('rtf', () => extractRtf(buffer));
    return {
      kind,
      mimeType: mime,
      text: res.text || summarizeBinary(filename, buffer, mime),
      note: res.note,
    };
  }

  if (kind === 'archive' || ['zip', 'gz', 'tgz', 'tar', 'rar', '7z'].includes(ext)) {
    if (ext === 'zip' || mime.includes('zip')) {
      const res = await safeRun('zip', () => extractZip(buffer));
      return {
        kind,
        mimeType: mime,
        text: res.text || summarizeBinary(filename, buffer, mime),
        note: res.note,
      };
    }
    return {
      kind,
      mimeType: mime,
      text: summarizeBinary(filename, buffer, mime),
      note: 'archive (not expanded)',
    };
  }

  if (kind === 'audio' || kind === 'video') {
    return {
      kind,
      mimeType: mime,
      text: summarizeBinary(filename, buffer, mime),
      note: `${kind} (no text extraction)`,
    };
  }

  if (kind === 'text' || kind === 'code' || kind === 'data' || 'eml' === ext) {
    if (ext === 'html' || ext === 'htm' || ext === 'xhtml' || mime.includes('html')) {
      const res = await safeRun('html', () => stripHtml(decodeUtf8(buffer)));
      return {
        kind,
        mimeType: mime,
        text: res.text || summarizeBinary(filename, buffer, mime),
        note: res.note,
      };
    }
    if (ext === 'csv' || ext === 'tsv' || kind === 'data' || mime === 'text/csv') {
      const res = await safeRun('text', () => extractCsvLike(buffer));
      return {
        kind,
        mimeType: mime,
        text: res.text || summarizeBinary(filename, buffer, mime),
        note: res.note,
      };
    }
    if (ext === 'eml' || mime === 'message/rfc822') {
      const res = await safeRun('email', () => extractEml(buffer));
      return {
        kind,
        mimeType: mime,
        text: res.text || summarizeBinary(filename, buffer, mime),
        note: res.note,
      };
    }
    if (looksBinary(buffer)) {
      return {
        kind: 'binary',
        mimeType: mime,
        text: summarizeBinary(filename, buffer, mime),
        note: 'binary',
      };
    }
    const res = await safeRun('text', () => decodeUtf8(buffer));
    return {
      kind,
      mimeType: mime,
      text: res.text || summarizeBinary(filename, buffer, mime),
      note: res.note,
    };
  }

  // Unknown / binary formats: keep a small metadata summary so the model knows
  // an attachment exists and the user can still see it in the UI.
  if (buffer.length <= MAX_BINARY_SCAN_BYTES && !looksBinary(buffer)) {
    const res = await safeRun('text', () => decodeUtf8(buffer));
    if (res.text) {
      return { kind, mimeType: mime, text: res.text, note: 'text' };
    }
  }
  return {
    kind,
    mimeType: mime,
    text: summarizeBinary(filename, buffer, mime),
    note: 'binary',
  };
}
