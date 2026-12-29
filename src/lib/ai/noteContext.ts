import type { AiNoteContext, OwnedTranscriptSegmentRow } from '@/lib/ownership';

export const MAX_NOTE_CONTEXT_CHARS = 240_000;

export function formatTranscriptTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatTranscriptLines(segments: OwnedTranscriptSegmentRow[]): string {
  return segments
    .filter((s) => s && typeof s.text === 'string' && s.text.trim())
    .map((s) => {
      const speaker = (s.speaker || 'Speaker').trim() || 'Speaker';
      return `[${formatTranscriptTime(Number(s.start_ms) || 0)}] ${speaker}: ${s.text.trim()}`;
    })
    .join('\n');
}

export function formatTranscriptText(segments: OwnedTranscriptSegmentRow[]): string {
  return formatTranscriptLines(segments);
}

/**
 * Note content (without the title header), including transcript segments if present.
 */
export function buildNoteContent(noteCtx: AiNoteContext): string {
  const content = noteCtx.note.content_md || '';
  const transcript = formatTranscriptLines(noteCtx.transcript || []);
  const transcriptBlock = transcript ? `\n\nTranscript:\n${transcript}` : '';
  return `${content}${transcriptBlock}`.trim();
}

/**
 * Build the untrusted note context string from server-loaded note data.
 * The caller/provider wraps this in ---BEGIN NOTE CONTEXT--- delimiters.
 */
export function buildNoteContext(noteCtx: AiNoteContext): string {
  const title = noteTitle(noteCtx);
  return `# ${title}\n${buildNoteContent(noteCtx)}`.trim();
}

export function noteTitle(noteCtx: AiNoteContext): string {
  return (noteCtx.note.title || '').trim() || 'Untitled';
}
