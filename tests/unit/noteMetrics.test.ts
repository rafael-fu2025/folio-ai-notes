import { describe, expect, it } from 'vitest';
import {
  deleteGuardSummary,
  evaluateDeleteGuard,
  type NoteSafetySnapshot,
} from '@/lib/ai/noteMetrics';
import { computeNoteRevision, displayNoteTitle, noteContentStats } from '@/lib/noteContent';

function snapshot(overrides: Partial<NoteSafetySnapshot> & { title?: string; content?: string } = {}): NoteSafetySnapshot {
  const title = overrides.title ?? '';
  const content = overrides.content ?? '';
  const counts = {
    transcriptCount: overrides.transcriptCount ?? 0,
    attachmentCount: overrides.attachmentCount ?? 0,
    hasAudio: overrides.hasAudio ?? false,
    flashcardCount: overrides.flashcardCount ?? 0,
  };
  const stats = noteContentStats({ title, content, ...counts });
  const updatedAt = overrides.updatedAt ?? 1000;
  const revision =
    overrides.revision ??
    computeNoteRevision({ title, content, updatedAtMs: updatedAt, ...counts });
  return {
    note: {
      id: '00000000-0000-0000-0000-000000000010',
      user_id: '00000000-0000-0000-0000-000000000001',
      notebook_id: null,
      title,
      note_type: 'Note',
      content_md: content,
      properties: {},
      tags: [],
      is_pinned: false,
      is_archived: false,
      is_private: false,
      share_token: null,
      share_expires_at: null,
      created_at: new Date(updatedAt),
      updated_at: new Date(updatedAt),
    },
    folder: 'Unfiled',
    title,
    displayTitle: displayNoteTitle(title),
    untitled: !stats.hasTitle,
    stats,
    updatedAt,
    revision,
    ...counts,
    ...overrides,
  };
}

describe('evaluateDeleteGuard', () => {
  it('allows deleting a truly empty note without confirmation', () => {
    const res = evaluateDeleteGuard(snapshot(), {});
    expect(res).toEqual({ allowed: true, reason: 'empty' });
  });

  it('blocks an untitled note that has content', () => {
    const snap = snapshot({
      title: '',
      content: 'Foundation University Acting Dean of CCS\n\nDetailed research notes.',
    });
    const res = evaluateDeleteGuard(snap, {});
    expect(res.allowed).toBe(false);
    if (!res.allowed) {
      expect(res.code).toBe('not_empty');
      expect(res.message).toContain('NOT empty');
      expect(res.message).toContain('untitled note with content is not empty');
      expect(res.summary.untitled).toBe(true);
      expect(res.summary.isEmpty).toBe(false);
      expect(res.summary.wordCount).toBeGreaterThan(3);
      expect(res.summary.displayTitle).toBe('Untitled note');
      expect(res.summary.preview).toContain('Foundation University');
      expect(res.summary.revision).toBe(snap.revision);
    }
  });

  it('blocks a non-empty note when confirmNonEmpty is true but revision is missing', () => {
    const res = evaluateDeleteGuard(snapshot({ title: 'Plan', content: 'Body' }), {
      confirmNonEmpty: true,
    });
    expect(res.allowed).toBe(false);
    if (!res.allowed) expect(res.code).toBe('not_empty');
  });

  it('blocks when revision is supplied but confirmation is not', () => {
    const snap = snapshot({ title: 'Plan', content: 'Body' });
    const res = evaluateDeleteGuard(snap, { expectedRevision: snap.revision });
    expect(res.allowed).toBe(false);
    if (!res.allowed) expect(res.code).toBe('not_empty');
  });

  it('blocks when the revision does not match the current note', () => {
    const snap = snapshot({ title: 'Plan', content: 'Body' });
    const res = evaluateDeleteGuard(snap, {
      confirmNonEmpty: true,
      expectedRevision: '0000000000000000',
    });
    expect(res.allowed).toBe(false);
    if (!res.allowed) {
      expect(res.code).toBe('revision_mismatch');
      expect(res.summary.revision).toBe(snap.revision);
    }
  });

  it('allows deleting a non-empty note with confirmation and the current revision', () => {
    const snap = snapshot({ title: 'Plan', content: 'Body' });
    const res = evaluateDeleteGuard(snap, {
      confirmNonEmpty: true,
      expectedRevision: snap.revision,
    });
    expect(res).toEqual({ allowed: true, reason: 'confirmed' });
  });

  it('requires confirmation for a note with only a transcript or an attachment', () => {
    for (const overrides of [{ transcriptCount: 2 }, { attachmentCount: 1 }, { hasAudio: true }, { flashcardCount: 1 }]) {
      const snap = snapshot(overrides);
      expect(evaluateDeleteGuard(snap, {}).allowed, JSON.stringify(overrides)).toBe(false);
      expect(
        evaluateDeleteGuard(snap, { confirmNonEmpty: true, expectedRevision: snap.revision }).allowed,
        JSON.stringify(overrides)
      ).toBe(true);
    }
  });

  it('blocks an untitled note whose only content is an image (not empty)', () => {
    const snap = snapshot({ title: '', content: '![scan](/api/attachments/abc)' });
    const res = evaluateDeleteGuard(snap, {});
    expect(res.allowed).toBe(false);
    if (!res.allowed) {
      expect(res.code).toBe('not_empty');
      expect(res.summary.preview).toContain('![scan]');
    }
  });
});

describe('deleteGuardSummary', () => {
  it('exposes identity fields the model and preview need', () => {
    const snap = snapshot({ title: 'Research', content: 'Some words here', attachmentCount: 2 });
    const summary = deleteGuardSummary(snap);
    expect(summary).toMatchObject({
      noteId: '00000000-0000-0000-0000-000000000010',
      title: 'Research',
      displayTitle: 'Research',
      untitled: false,
      isEmpty: false,
      wordCount: 3,
      revision: snap.revision,
    });
    expect(summary.flags).toEqual(['2 attachments']);
  });
});
