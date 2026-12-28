import { describe, expect, it } from 'vitest';
import {
  mergeServerNotes,
  planSyncReaction,
  resolveActiveNoteId,
  shouldKeepLocalNote,
} from '@/lib/workspaceSync';
import type { Note } from '@/lib/types';

function note(overrides: Partial<Note> & { id: string }): Note {
  return {
    title: 'Untitled',
    notebookId: null,
    folder: 'Unfiled',
    type: 'Note',
    properties: {},
    tags: [],
    pinned: false,
    archived: false,
    hasTranscript: false,
    transcript: [],
    snapshots: [],
    createdAt: 0,
    updatedAt: 0,
    content: '',
    ...overrides,
  };
}

const noPending = {
  queuedIds: new Set<string>(),
  hasPendingTimer: () => false,
  hasInFlightSave: () => false,
};

describe('shouldKeepLocalNote', () => {
  it('keeps local when a debounce timer, in-flight save, or queue entry exists', () => {
    expect(
      shouldKeepLocalNote('a', { hasPendingTimer: true, hasInFlightSave: false, queuedIds: new Set() })
    ).toBe(true);
    expect(
      shouldKeepLocalNote('a', { hasPendingTimer: false, hasInFlightSave: true, queuedIds: new Set() })
    ).toBe(true);
    expect(
      shouldKeepLocalNote('a', {
        hasPendingTimer: false,
        hasInFlightSave: false,
        queuedIds: new Set(['a']),
      })
    ).toBe(true);
    expect(
      shouldKeepLocalNote('a', {
        hasPendingTimer: false,
        hasInFlightSave: false,
        queuedIds: new Set(['b']),
      })
    ).toBe(false);
  });
});

describe('mergeServerNotes', () => {
  it('uses the server copy for notes with no pending local work', () => {
    const server = [note({ id: 'a', title: 'server', content: 'srv' })];
    const local = [note({ id: 'a', title: 'local', content: 'loc' })];
    const merged = mergeServerNotes({
      serverNotes: server,
      localNotes: local,
      pendingDeletes: { noteIds: new Set(), notebookIds: new Set() },
      ...noPending,
    });
    expect(merged).toHaveLength(1);
    expect(merged[0].title).toBe('server');
  });

  it('preserves the local copy while a note has pending changes', () => {
    const server = [note({ id: 'a', title: 'server', content: 'srv' })];
    const local = [note({ id: 'a', title: 'local', content: 'loc' })];
    const merged = mergeServerNotes({
      serverNotes: server,
      localNotes: local,
      pendingDeletes: { noteIds: new Set(), notebookIds: new Set() },
      queuedIds: new Set(['a']),
      hasPendingTimer: () => false,
      hasInFlightSave: () => false,
    });
    expect(merged[0].title).toBe('local');
  });

  it('excludes notes with a deferred delete', () => {
    const server = [note({ id: 'a' }), note({ id: 'b' })];
    const merged = mergeServerNotes({
      serverNotes: server,
      localNotes: [],
      pendingDeletes: { noteIds: new Set(['a']), notebookIds: new Set() },
      ...noPending,
    });
    expect(merged.map((n) => n.id)).toEqual(['b']);
  });

  it('detaches notes whose notebook has a deferred delete', () => {
    const server = [note({ id: 'a', notebookId: 'nb1', folder: 'Work' })];
    const merged = mergeServerNotes({
      serverNotes: server,
      localNotes: [],
      pendingDeletes: { noteIds: new Set(), notebookIds: new Set(['nb1']) },
      ...noPending,
    });
    expect(merged[0].notebookId).toBeNull();
    expect(merged[0].folder).toBe('Unfiled');
  });

  it('does not resurrect a local-only note that the server no longer has', () => {
    // Only server notes are iterated; local notes are merged into matching ids.
    const merged = mergeServerNotes({
      serverNotes: [],
      localNotes: [note({ id: 'stale' })],
      pendingDeletes: { noteIds: new Set(), notebookIds: new Set() },
      ...noPending,
    });
    expect(merged).toEqual([]);
  });

  it('keeps a just-created local note that a stale server snapshot omits', () => {
    const fresh = note({ id: 'fresh', title: 'Just created' });
    const merged = mergeServerNotes({
      serverNotes: [note({ id: 'old' })],
      localNotes: [fresh, note({ id: 'other-local-only' })],
      pendingDeletes: { noteIds: new Set(), notebookIds: new Set() },
      ...noPending,
      preserveLocalIds: new Set(['fresh']),
    });
    expect(merged.map((n) => n.id)).toEqual(['fresh', 'old']);
  });

  it('does not duplicate a just-created note once the server snapshot includes it', () => {
    const fresh = note({ id: 'fresh', title: 'Just created' });
    const merged = mergeServerNotes({
      serverNotes: [note({ id: 'fresh', title: 'Just created' })],
      localNotes: [fresh],
      pendingDeletes: { noteIds: new Set(), notebookIds: new Set() },
      ...noPending,
      preserveLocalIds: new Set(['fresh']),
    });
    expect(merged.map((n) => n.id)).toEqual(['fresh']);
  });
});

describe('resolveActiveNoteId', () => {
  it('keeps the current selection when it still exists', () => {
    expect(resolveActiveNoteId('a', [note({ id: 'a' }), note({ id: 'b' })])).toBe('a');
  });

  it('falls back to the first non-archived note', () => {
    expect(
      resolveActiveNoteId('gone', [
        note({ id: 'arch', archived: true }),
        note({ id: 'live' }),
      ])
    ).toBe('live');
  });

  it('returns null when no note exists', () => {
    expect(resolveActiveNoteId('a', [])).toBeNull();
  });
});

describe('planSyncReaction', () => {
  const CLIENT = 'client-1';

  it('ignores echoes of this client’s own writes', () => {
    expect(planSyncReaction({ resource: 'note', id: 'n1', clientId: CLIENT }, CLIENT)).toEqual({
      kind: 'ignore',
    });
  });

  it('refetches a single note for note and transcript events with an id', () => {
    expect(planSyncReaction({ resource: 'note', id: 'n1' }, CLIENT)).toEqual({
      kind: 'note',
      noteId: 'n1',
    });
    expect(planSyncReaction({ resource: 'transcript', id: 'n2' }, CLIENT)).toEqual({
      kind: 'note',
      noteId: 'n2',
    });
  });

  it('targets calendar/notebook/recipe/proposal list refreshes', () => {
    for (const resource of ['calendar', 'notebook', 'recipe', 'proposal'] as const) {
      expect(planSyncReaction({ resource }, CLIENT)).toEqual({ kind: 'resource', resource });
    }
  });

  it('falls back to a full sync for workspace or unknown/id-less events', () => {
    expect(planSyncReaction({ resource: 'workspace' }, CLIENT)).toEqual({ kind: 'full' });
    expect(planSyncReaction({ resource: 'note' }, CLIENT)).toEqual({ kind: 'full' });
    expect(planSyncReaction({}, CLIENT)).toEqual({ kind: 'full' });
  });
});
