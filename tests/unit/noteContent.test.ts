import { describe, expect, it } from 'vitest';
import {
  computeNoteRevision,
  displayNoteTitle,
  noteContentStats,
  stripMarkdownToText,
} from '@/lib/noteContent';

describe('noteContentStats emptiness', () => {
  it('treats a fully blank note as empty', () => {
    const stats = noteContentStats({ title: '', content: '' });
    expect(stats.isEmpty).toBe(true);
    expect(stats.hasTitle).toBe(false);
    expect(stats.hasBody).toBe(false);
    expect(stats.preview).toBe('');
    expect(stats.flags).toEqual([]);
  });

  it('treats whitespace-only title and body as empty', () => {
    expect(noteContentStats({ title: '   ', content: '\n\n\t  ' }).isEmpty).toBe(true);
  });

  it('never treats an untitled note with content as empty', () => {
    const stats = noteContentStats({
      title: '',
      content: 'Foundation University Acting Dean of CCS\n\nAppointment details and background research.',
    });
    expect(stats.isEmpty).toBe(false);
    expect(stats.hasTitle).toBe(false);
    expect(stats.hasBody).toBe(true);
    expect(stats.wordCount).toBeGreaterThan(5);
    expect(stats.preview).toContain('Foundation University');
    expect(stats.preview).not.toBe('Empty note');
  });

  it('treats a title-only note as not empty', () => {
    const stats = noteContentStats({ title: 'Meeting notes', content: '' });
    expect(stats.isEmpty).toBe(false);
    expect(stats.hasTitle).toBe(true);
    expect(stats.preview).toBe('');
  });

  it('treats heading-only, image-only and Markdown-only bodies as content', () => {
    expect(noteContentStats({ title: '', content: '# ' }).isEmpty).toBe(false);
    expect(noteContentStats({ title: '', content: '![diagram](/api/attachments/abc)' }).isEmpty).toBe(false);
    expect(noteContentStats({ title: '', content: '---' }).isEmpty).toBe(false);
    expect(noteContentStats({ title: '', content: '> ' }).isEmpty).toBe(false);
    expect(noteContentStats({ title: '', content: '- [ ] ' }).isEmpty).toBe(false);
  });

  it('treats transcript, attachment, audio or flashcard only notes as not empty', () => {
    expect(noteContentStats({ title: '', content: '', transcriptCount: 1 }).isEmpty).toBe(false);
    expect(noteContentStats({ title: '', content: '', attachmentCount: 1 }).isEmpty).toBe(false);
    expect(noteContentStats({ title: '', content: '', hasAudio: true }).isEmpty).toBe(false);
    expect(noteContentStats({ title: '', content: '', flashcardCount: 2 }).isEmpty).toBe(false);
  });

  it('lists artifact flags in a stable order', () => {
    const stats = noteContentStats({
      title: '',
      content: 'body',
      transcriptCount: 3,
      attachmentCount: 2,
      hasAudio: true,
      flashcardCount: 1,
    });
    expect(stats.flags).toEqual(['Transcript', '2 attachments', 'Audio', '1 flashcard']);
  });

  it('falls back to raw trimmed content for an image-only body preview', () => {
    const stats = noteContentStats({ title: '', content: '![diagram](/api/attachments/abc)' });
    expect(stats.preview).toBe('![diagram](/api/attachments/abc)');
    expect(stats.wordCount).toBe(0);
  });

  it('truncates long previews with an ellipsis', () => {
    const stats = noteContentStats({ title: '', content: 'word '.repeat(120) });
    expect(stats.preview.length).toBeLessThanOrEqual(201);
    expect(stats.preview.endsWith('…')).toBe(true);
  });
});

describe('stripMarkdownToText', () => {
  it('removes headings, emphasis, links, code fences and wiki-link brackets', () => {
    const text = stripMarkdownToText(
      '# Title\n\nSome **bold** and _italic_ text with [a link](https://example.com) and [[Other Note]].\n\n```js\nconst x = 1;\n```\n\n- item'
    );
    expect(text).not.toMatch(/[#*_`\[\]]/);
    expect(text).toContain('Title');
    expect(text).toContain('bold');
    expect(text).toContain('a link');
    expect(text).toContain('Other Note');
  });
});

describe('displayNoteTitle', () => {
  it('returns the stored title when present and a placeholder otherwise', () => {
    expect(displayNoteTitle('Quarterly Plan')).toBe('Quarterly Plan');
    expect(displayNoteTitle('   ')).toBe('Untitled note');
    expect(displayNoteTitle(null)).toBe('Untitled note');
  });
});

describe('computeNoteRevision', () => {
  const base = { title: 'Plan', content: 'Hello world', updatedAtMs: 1000 };

  it('is deterministic and short', () => {
    const rev = computeNoteRevision(base);
    expect(rev).toMatch(/^[0-9a-f]{16}$/);
    expect(computeNoteRevision({ ...base })).toBe(rev);
  });

  it('changes when any meaningful field changes', () => {
    const rev = computeNoteRevision(base);
    expect(computeNoteRevision({ ...base, title: 'Plan 2' })).not.toBe(rev);
    expect(computeNoteRevision({ ...base, content: 'Hello world!' })).not.toBe(rev);
    expect(computeNoteRevision({ ...base, updatedAtMs: 1001 })).not.toBe(rev);
    expect(computeNoteRevision({ ...base, transcriptCount: 1 })).not.toBe(rev);
    expect(computeNoteRevision({ ...base, attachmentCount: 1 })).not.toBe(rev);
    expect(computeNoteRevision({ ...base, hasAudio: true })).not.toBe(rev);
    expect(computeNoteRevision({ ...base, flashcardCount: 1 })).not.toBe(rev);
  });

  it('is not confused by field boundaries', () => {
    expect(computeNoteRevision({ title: 'ab', content: 'c', updatedAtMs: 1 })).not.toBe(
      computeNoteRevision({ title: 'a', content: 'bc', updatedAtMs: 1 })
    );
  });
});
