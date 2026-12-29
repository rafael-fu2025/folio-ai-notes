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
const MAX_ARCHIVE_ENTRY_BYTES = 15 * 1024 * 1024;
const MAX_ARCHIVE_COMPRESSION_RATIO = 100;
const MIN_RATIO_CHECK_BYTES = 64 * 1024;

export class ArchiveLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchiveLimitError';
  }
}

/**
 * Bomb-safe ZIP extraction (F-06): validates declared entry count, per-entry
 * size, total uncompressed size, and compression ratio BEFORE fflate allocates
 * decompression buffers, then verifies actual decompressed totals.
 */
export function safeUnzip(
  buffer: Buffer,
  opts: {
    maxEntries?: number;
    maxTotalBytes?: number;
    maxEntryBytes?: number;
    maxRatio?: number;
    nameFilter?: (name: string) => boolean;
  } = {}
): Record<string, Uint8Array> {
  const maxEntries = opts.maxEntries ?? MAX_ARCHIVE_ENTRIES;
  const maxTotalBytes = opts.maxTotalBytes ?? MAX_ARCHIVE_TOTAL_BYTES;
  const maxEntryBytes = opts.maxEntryBytes ?? MAX_ARCHIVE_ENTRY_BYTES;
  const maxRatio = opts.maxRatio ?? MAX_ARCHIVE_COMPRESSION_RATIO;

  let inspectedEntries = 0;
  let declaredTotal = 0;

  const files = unzipSync(new Uint8Array(buffer), {
    filter(file) {
      inspectedEntries += 1;
      if (inspectedEntries > maxEntries * 5) {
        throw new ArchiveLimitError('Archive contains too many entries.');
      }
      if (opts.nameFilter && !opts.nameFilter(file.name)) {
        return false;
      }
      const origSize = Number(file.originalSize || 0);
      const compSize = Math.max(1, Number(file.size || 0));
      if (origSize > maxEntryBytes) {
        throw new ArchiveLimitError('Archive entry exceeds maximum allowed uncompressed size.');
      }
      if (origSize >= MIN_RATIO_CHECK_BYTES && origSize / compSize > maxRatio) {
        throw new ArchiveLimitError('Archive rejected due to suspicious compression ratio.');
      }
      declaredTotal += origSize;
      if (declaredTotal > maxTotalBytes) {
        throw new ArchiveLimitError('Archive exceeds maximum allowed uncompressed size.');
      }
      return true;
    },
  });

  // Secondary check against forged central-directory sizes.
  let actualTotal = 0;
  const entries = Object.values(files);
  if (entries.length > maxEntries) {
    throw new ArchiveLimitError('Archive contains too many entries.');
  }
  for (const data of entries) {
    if (data.byteLength > maxEntryBytes) {
      throw new ArchiveLimitError('Archive entry exceeds maximum allowed uncompressed size.');
    }
    actualTotal += data.byteLength;
    if (actualTotal > maxTotalBytes) {
      throw new ArchiveLimitError('Archive exceeds maximum allowed uncompressed size.');
    }
  }
  return files;
}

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

function decodeXmlEntities(xml: string): string {
  return xml
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function excelColToIndex(colLetters: string): number {
  let idx = 0;
  for (let i = 0; i < colLetters.length; i++) {
    idx = idx * 26 + (colLetters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let si: RegExpExecArray | null;
  while ((si = siRe.exec(xml)) !== null) {
    const inner = si[1];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let t: RegExpExecArray | null;
    const chunks: string[] = [];
    while ((t = tRe.exec(inner)) !== null) {
      chunks.push(decodeXmlEntities(t[1]));
    }
    out.push(chunks.join(''));
  }
  return out;
}

function extractXlsxSheetCsv(sheetXml: string, sharedStrings: string[]): string {
  const rows: string[] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(sheetXml)) !== null) {
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch: RegExpExecArray | null;
    let nextCol = 0;
    while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      const refMatch = /\br="([A-Z]+)\d+"/i.exec(attrs);
      const colIdx = refMatch ? excelColToIndex(refMatch[1].toUpperCase()) : nextCol;
      nextCol = colIdx + 1;

      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let t: RegExpExecArray | null;
        const parts: string[] = [];
        while ((t = tRe.exec(body)) !== null) parts.push(decodeXmlEntities(t[1]));
        value = parts.join('');
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        const raw = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number.parseInt(raw, 10);
          value = Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
        } else if (cellType === 'b') {
          value = raw === '1' ? 'TRUE' : 'FALSE';
        } else {
          value = raw;
        }
      }

      if (colIdx < 256) {
        while (cells.length < colIdx) cells.push('');
        cells[colIdx] = value;
      }
    }
    if (cells.some((c) => c !== '')) {
      rows.push(cells.map(escapeCsvCell).join(','));
    }
  }
  return rows.join('\n');
}

function extractOdsSpreadsheet(files: Record<string, Uint8Array>): string {
  const content = files['content.xml'];
  if (!content) return '';
  const xml = Buffer.from(content).toString('utf8');
  const parts: string[] = [];
  const tableRe = /<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g;
  let tm: RegExpExecArray | null;
  let sheetIdx = 0;
  while ((tm = tableRe.exec(xml)) !== null) {
    sheetIdx += 1;
    const nameMatch = /table:name="([^"]+)"/.exec(tm[1]);
    const sheetName = nameMatch ? decodeXmlEntities(nameMatch[1]) : `Sheet${sheetIdx}`;
    const rows: string[] = [];
    const rowRe = /<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/g;
    let rm: RegExpExecArray | null;
    while ((rm = rowRe.exec(tm[2])) !== null) {
      const cells: string[] = [];
      const cellRe = /<table:table-cell\b([^>]*)(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g;
      let cm: RegExpExecArray | null;
      while ((cm = cellRe.exec(rm[1])) !== null) {
        const repeatMatch = /table:number-columns-repeated="(\d+)"/.exec(cm[1]);
        const repeat = Math.min(20, Number.parseInt(repeatMatch?.[1] || '1', 10) || 1);
        const cellBody = cm[2] || '';
        const text = stripHtml(cellBody).replace(/\s+/g, ' ').trim();
        for (let r = 0; r < repeat && cells.length < 256; r++) {
          cells.push(text);
        }
      }
      while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
      if (cells.length > 0) rows.push(cells.map(escapeCsvCell).join(','));
    }
    if (rows.length > 0) {
      parts.push(`## Sheet: ${sheetName}\n${rows.join('\n')}`);
    }
  }
  return parts.join('\n\n');
}

/**
 * Dependency-free, bomb-safe OOXML (.xlsx/.xlsm) and OpenDocument (.ods)
 * spreadsheet extractor (replaces vulnerable `xlsx` package — F-07).
 */
async function extractSpreadsheet(buffer: Buffer): Promise<string> {
  const files = safeUnzip(buffer, {
    nameFilter: (name) =>
      name === 'content.xml' ||
      name === 'xl/workbook.xml' ||
      name === 'xl/_rels/workbook.xml.rels' ||
      name === 'xl/sharedStrings.xml' ||
      /^xl\/worksheets\/sheet\d+\.xml$/i.test(name),
  });

  if (files['content.xml'] && !files['xl/workbook.xml']) {
    return extractOdsSpreadsheet(files);
  }

  const sharedStrings = files['xl/sharedStrings.xml']
    ? parseSharedStrings(Buffer.from(files['xl/sharedStrings.xml']).toString('utf8'))
    : [];

  // Map relationship IDs -> worksheet target paths
  const relTargets = new Map<string, string>();
  if (files['xl/_rels/workbook.xml.rels']) {
    const relsXml = Buffer.from(files['xl/_rels/workbook.xml.rels']).toString('utf8');
    const relRe = /<Relationship\b([^>]*)\/?>/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const id = /\bId="([^"]+)"/.exec(rm[1])?.[1];
      const target = /\bTarget="([^"]+)"/.exec(rm[1])?.[1];
      if (id && target) {
        const clean = target.replace(/^\/+/, '');
        relTargets.set(id, clean.startsWith('xl/') ? clean : `xl/${clean}`);
      }
    }
  }

  const sheets: Array<{ name: string; path: string }> = [];
  if (files['xl/workbook.xml']) {
    const wbXml = Buffer.from(files['xl/workbook.xml']).toString('utf8');
    const sheetRe = /<sheet\b([^>]*)\/?>/g;
    let sm: RegExpExecArray | null;
    let idx = 0;
    while ((sm = sheetRe.exec(wbXml)) !== null) {
      idx += 1;
      const name = decodeXmlEntities(/\bname="([^"]+)"/.exec(sm[1])?.[1] || `Sheet${idx}`);
      const rId = /\br:id="([^"]+)"/.exec(sm[1])?.[1];
      const targetPath = (rId && relTargets.get(rId)) || `xl/worksheets/sheet${idx}.xml`;
      sheets.push({ name, path: targetPath });
    }
  }

  if (sheets.length === 0) {
    const fallbackNames = Object.keys(files)
      .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))
      .sort();
    fallbackNames.forEach((path, i) => sheets.push({ name: `Sheet${i + 1}`, path }));
  }

  const parts: string[] = [];
  for (const sheet of sheets) {
    const sheetBuf = files[sheet.path];
    if (!sheetBuf) continue;
    const csv = extractXlsxSheetCsv(Buffer.from(sheetBuf).toString('utf8'), sharedStrings);
    if (csv.trim()) {
      parts.push(`## Sheet: ${sheet.name}\n${csv.trim()}`);
    }
  }
  return parts.join('\n\n');
}

function extractPptx(buffer: Buffer): string {
  const files = safeUnzip(buffer, {
    nameFilter: (name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name),
  });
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
  const files = safeUnzip(buffer, {
    nameFilter: (name) => name === 'content.xml',
  });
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
  const files = safeUnzip(buffer, {
    nameFilter: (name) => /\.(x?html?|htm)$/i.test(name),
  });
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
  const files = safeUnzip(buffer);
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
