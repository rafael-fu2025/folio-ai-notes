/**
 * Canonical note emptiness / content metrics shared by the workspace UI and
 * the AI agent tools. Pure and client-safe (no Node imports).
 *
 * A note is empty ONLY when it has no title, no body, no transcript, no
 * attachments, no audio, and no flashcards. "Untitled" means the title is
 * missing — it never implies the note is empty.
 */

export interface NoteContentInput {
  title?: string | null;
  content?: string | null;
  transcriptCount?: number;
  attachmentCount?: number;
  hasAudio?: boolean;
  flashcardCount?: number;
}

export interface NoteContentStats {
  hasTitle: boolean;
  hasBody: boolean;
  isEmpty: boolean;
  /** Visible words after Markdown syntax is stripped. */
  wordCount: number;
  /** Raw character count of the Markdown body. */
  charCount: number;
  /** Clean visible text excerpt (never the literal "Empty note"). */
  preview: string;
  /** Human-readable extras such as "Transcript", "2 attachments", "Audio". */
  flags: string[];
}

const PREVIEW_MAX_CHARS = 200;

function toCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Strip Markdown syntax to the text a reader actually sees. */
export function stripMarkdownToText(markdown: string): string {
  return String(markdown || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<img[^>]*>/gi, ' ')
    .replace(/<\/?a[^>]*>/gi, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*\|?[\s:-]+\|[\s|:-]*$/gm, ' ')
    .replace(/[*_~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Untitled note" placeholder used wherever a blank title would otherwise show. */
export function displayNoteTitle(title?: string | null): string {
  const clean = String(title ?? '').trim();
  return clean || 'Untitled note';
}

export function noteContentFlags(input: NoteContentInput): string[] {
  const flags: string[] = [];
  const transcriptCount = toCount(input.transcriptCount);
  const attachmentCount = toCount(input.attachmentCount);
  const flashcardCount = toCount(input.flashcardCount);
  if (transcriptCount > 0) flags.push('Transcript');
  if (attachmentCount > 0) flags.push(`${attachmentCount} attachment${attachmentCount === 1 ? '' : 's'}`);
  if (input.hasAudio) flags.push('Audio');
  if (flashcardCount > 0) flags.push(`${flashcardCount} flashcard${flashcardCount === 1 ? '' : 's'}`);
  return flags;
}

export function noteContentStats(input: NoteContentInput): NoteContentStats {
  const title = String(input.title ?? '');
  const content = String(input.content ?? '');
  const transcriptCount = toCount(input.transcriptCount);
  const attachmentCount = toCount(input.attachmentCount);
  const flashcardCount = toCount(input.flashcardCount);
  const hasAudio = Boolean(input.hasAudio);

  const hasTitle = title.trim().length > 0;
  const hasBody = content.trim().length > 0;
  const isEmpty = !hasTitle && !hasBody && transcriptCount === 0 && attachmentCount === 0 && !hasAudio && flashcardCount === 0;

  const visible = stripMarkdownToText(content);
  const wordCount = visible ? visible.split(/\s+/).filter(Boolean).length : 0;
  // Image-only / raw-HTML bodies clean to "" — fall back to the trimmed raw body
  // so a note with content never reports an empty preview.
  const rawPreview = (visible || content.trim()).slice(0, PREVIEW_MAX_CHARS);
  const preview = rawPreview.length < (visible || content.trim()).length ? `${rawPreview.trimEnd()}…` : rawPreview;

  return {
    hasTitle,
    hasBody,
    isEmpty,
    wordCount,
    charCount: content.length,
    preview,
    flags: noteContentFlags({ transcriptCount, attachmentCount, hasAudio, flashcardCount }),
  };
}

export interface NoteRevisionInput extends NoteContentInput {
  updatedAtMs?: number | null;
}

/** 64-bit FNV-1a (32-bit halves; no BigInt so older TS targets work). */
function fnv1a64(text: string): string {
  // Two independent 32-bit FNV-1a passes with different offsets.
  const hash32 = (offset: number): string => {
    let h = offset >>> 0;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  return hash32(0x811c9dc5) + hash32(0x9e3779b9);
}

/**
 * Short deterministic fingerprint of everything that makes a note "the same
 * note": title, body, updated time, and attached artifacts. Used to detect a
 * note changing between an approval proposal and the user's click.
 */
export function computeNoteRevision(input: NoteRevisionInput): string {
  const payload = [
    'v1',
    String(input.title ?? ''),
    String(input.content ?? ''),
    String(input.updatedAtMs ?? ''),
    String(toCount(input.transcriptCount)),
    String(toCount(input.attachmentCount)),
    input.hasAudio ? '1' : '0',
    String(toCount(input.flashcardCount)),
  ].join('\u0000');
  return fnv1a64(payload);
}

export function notesHaveSameRevision(a?: string | null, b?: string | null): boolean {
  return Boolean(a) && Boolean(b) && a === b;
}

/**
 * Short card/list preview for a note. Shows visible text, or the attached
 * artifacts when the body is empty (e.g. a transcript-only note), and only
 * falls back to "Empty note" when the note is truly empty.
 */
export function noteCardPreview(input: NoteContentInput, maxLength = 160): string {
  const stats = noteContentStats(input);
  const source = stats.preview || stats.flags.join(' · ');
  if (!source) return 'Empty note';
  return source.length > maxLength ? `${source.slice(0, maxLength).trimEnd()}…` : source;
}
