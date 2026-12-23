export interface NoteMetaSuggestion {
  title: string;
  tags: string[];
}

/** True for empty or placeholder titles that AI may safely replace. */
export function isUntitledNoteTitle(title: string): boolean {
  const clean = (title || '').trim();
  return !clean || /^untitled(?:\s+note)?$/i.test(clean);
}

export function sanitizeSuggestedTitle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let title = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  title = title.replace(/^#+\s*/, '');
  title = title.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  title = title.replace(/[.!?:;]+$/g, '').trim();
  if (title.length > 120) title = title.slice(0, 120).trim();
  return title;
}

export function normalizeNoteTag(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const tag = raw
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/[\s_]+/g, '-')
    .replace(/[^\w\u00C0-\uFFFF-]+/g, '-')
    .replace(/_+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return tag.slice(0, 48).replace(/-+$/g, '');
}

export function sanitizeSuggestedTags(raw: unknown, max = 8): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const tag = normalizeNoteTag(item);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= max) break;
  }
  return out;
}

/** Parse the model's JSON reply, tolerating code fences or surrounding prose. */
export function parseNoteMetaResponse(rawText: string): NoteMetaSuggestion {
  const cleaned = (rawText || '')
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  const attempts = [cleaned];
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) attempts.push(cleaned.slice(start, end + 1));
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate) as { title?: unknown; tags?: unknown };
      if (parsed && typeof parsed === 'object') {
        return {
          title: sanitizeSuggestedTitle(parsed.title),
          tags: sanitizeSuggestedTags(parsed.tags),
        };
      }
    } catch {
      // try next candidate
    }
  }
  return { title: '', tags: [] };
}

/**
 * Build the note patch from a suggestion:
 * - title is only filled when the note is untitled (or still has a previous
 *   AI-suggested title that the user has not edited)
 * - tags are merged into existing tags (deduped, never removed)
 */
export function buildNoteMetaPatch(
  current: { title: string; tags: string[] },
  suggestion: Partial<NoteMetaSuggestion>,
  opts?: { previousAiTitle?: string | null }
): { title?: string; tags?: string[] } {
  const patch: { title?: string; tags?: string[] } = {};
  const suggestedTitle = sanitizeSuggestedTitle(suggestion.title);
  if (suggestedTitle) {
    const currentTitle = (current.title || '').trim();
    const previous = (opts?.previousAiTitle || '').trim().toLowerCase();
    const canReplace =
      isUntitledNoteTitle(currentTitle) ||
      (Boolean(previous) && currentTitle.toLowerCase() === previous);
    if (canReplace && currentTitle.toLowerCase() !== suggestedTitle.toLowerCase()) {
      patch.title = suggestedTitle;
    }
  }
  const suggestedTags = sanitizeSuggestedTags(suggestion.tags);
  if (suggestedTags.length > 0) {
    const existingTags = (current.tags || []).map((t) => t.toLowerCase());
    const seen = new Set(existingTags);
    const merged = [...(current.tags || [])];
    for (const tag of suggestedTags) {
      if (seen.has(tag)) continue;
      seen.add(tag);
      merged.push(tag);
    }
    if (merged.length !== (current.tags || []).length) patch.tags = merged;
  }
  return patch;
}
