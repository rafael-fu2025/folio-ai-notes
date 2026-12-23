import { describe, expect, it } from 'vitest';
import {
  buildNoteMetaPatch,
  isUntitledNoteTitle,
  normalizeNoteTag,
  parseNoteMetaResponse,
  sanitizeSuggestedTags,
  sanitizeSuggestedTitle,
} from '@/lib/noteMeta';
import { aiNoteMetaSchema } from '@/lib/validation';

describe('note metadata helpers', () => {
  it('detects placeholder titles that AI may replace', () => {
    expect(isUntitledNoteTitle('')).toBe(true);
    expect(isUntitledNoteTitle('   ')).toBe(true);
    expect(isUntitledNoteTitle('Untitled')).toBe(true);
    expect(isUntitledNoteTitle('Untitled note')).toBe(true);
    expect(isUntitledNoteTitle('Product Launch Notes')).toBe(false);
  });

  it('sanitizes suggested titles', () => {
    expect(sanitizeSuggestedTitle('  "Q3 Launch Plan."  ')).toBe('Q3 Launch Plan');
    expect(sanitizeSuggestedTitle('## Team Sync')).toBe('Team Sync');
    expect(sanitizeSuggestedTitle('Line one\n\tline two')).toBe('Line one line two');
    expect(sanitizeSuggestedTitle('x'.repeat(200)).length).toBe(120);
    expect(sanitizeSuggestedTitle(null)).toBe('');
  });

  it('normalizes and dedupes suggested tags', () => {
    expect(normalizeNoteTag('#Product Launch')).toBe('product-launch');
    expect(normalizeNoteTag('  QA_Testing ')).toBe('qa-testing');
    expect(normalizeNoteTag('日本語 メモ')).toBe('日本語-メモ');
    expect(
      sanitizeSuggestedTags(['Product', '#product', 'Q3 Plan', '', 'Q3_Plan', 'ai', 'ai', 'ai'])
    ).toEqual(['product', 'q3-plan', 'ai']);
    expect(sanitizeSuggestedTags(['a', 'b', 'c'], 2)).toEqual(['a', 'b']);
    expect(sanitizeSuggestedTags('not-an-array')).toEqual([]);
  });

  it('parses fenced or prose-wrapped JSON metadata responses', () => {
    expect(
      parseNoteMetaResponse('```json\n{"title":"Team Sync","tags":["Product","Q3"]}\n```')
    ).toEqual({ title: 'Team Sync', tags: ['product', 'q3'] });
    expect(
      parseNoteMetaResponse('Sure: {"title": "Weekly Review.", "tags": ["#Planning"]} done')
    ).toEqual({ title: 'Weekly Review', tags: ['planning'] });
    expect(parseNoteMetaResponse('not json')).toEqual({ title: '', tags: [] });
  });

  it('patches only untitled/AI titles and merges tags without removing user tags', () => {
    expect(
      buildNoteMetaPatch({ title: 'Untitled note', tags: ['mine'] }, { title: 'Launch Plan', tags: ['product', 'mine'] })
    ).toEqual({ title: 'Launch Plan', tags: ['mine', 'product'] });

    // Never overwrite a title the user typed.
    expect(
      buildNoteMetaPatch({ title: 'My custom title', tags: [] }, { title: 'AI title', tags: ['ai'] })
    ).toEqual({ tags: ['ai'] });

    // An earlier AI title may be refined as long as the user didn't change it.
    expect(
      buildNoteMetaPatch(
        { title: 'Old AI Title', tags: [] },
        { title: 'Better AI Title', tags: [] },
        { previousAiTitle: 'Old AI Title' }
      )
    ).toEqual({ title: 'Better AI Title' });

    expect(
      buildNoteMetaPatch(
        { title: 'Old AI Title Edited', tags: [] },
        { title: 'Better AI Title', tags: [] },
        { previousAiTitle: 'Old AI Title' }
      )
    ).toEqual({});
  });

  it('validates the note-meta request schema', () => {
    const id = '00000000-0000-0000-0000-000000000002';
    expect(aiNoteMetaSchema.safeParse({ noteId: id }).success).toBe(true);
    expect(aiNoteMetaSchema.safeParse({ noteId: id, content: 'hello' }).success).toBe(true);
    expect(aiNoteMetaSchema.safeParse({ noteId: 'bad' }).success).toBe(false);
  });
});
