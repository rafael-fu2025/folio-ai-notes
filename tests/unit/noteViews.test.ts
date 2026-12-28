import { describe, expect, it } from 'vitest';
import {
  countNotesInNotebook,
  filterAndSortNotes,
  getMoveTargets,
  getViewDisplayTitle,
  isNoteInNotebook,
  isNoteInStructuralView,
  isNoteUnfiled,
  resolveViewActiveNoteId,
  resolveViewAfterMove,
} from '@/lib/noteViews';
import type { Note, Notebook } from '@/lib/types';

const NB_A: Notebook = { id: 'nb-a', name: 'Alpha', createdAt: 1 };
const NB_B: Notebook = { id: 'nb-b', name: 'Beta', createdAt: 2 };
const NOTEBOOKS = [NB_A, NB_B];

function makeNote(overrides: Partial<Note> & { id: string }): Note {
  return {
    title: 'Note',
    notebookId: NB_A.id,
    folder: NB_A.name,
    type: 'Note',
    properties: {},
    tags: [],
    pinned: false,
    archived: false,
    hasTranscript: false,
    transcript: [],
    snapshots: [],
    createdAt: 100,
    updatedAt: 100,
    content: '',
    ...overrides,
  };
}

describe('notebook membership helpers', () => {
  it('identifies Unfiled notes by missing notebookId and folder', () => {
    expect(isNoteUnfiled({ notebookId: null, folder: 'Unfiled' })).toBe(true);
    expect(isNoteUnfiled({ notebookId: null, folder: '' })).toBe(true);
    expect(isNoteUnfiled({ notebookId: NB_A.id, folder: 'Alpha' })).toBe(false);
  });

  it('matches a notebook by id first, falling back to name', () => {
    const n = makeNote({ id: 'n1', notebookId: NB_A.id, folder: 'Alpha' });
    expect(isNoteInNotebook(n, 'Alpha', NOTEBOOKS)).toBe(true);
    expect(isNoteInNotebook(n, 'Beta', NOTEBOOKS)).toBe(false);
    // Stale folder text but matching id still resolves to Alpha
    const mismatchedText = makeNote({ id: 'n2', notebookId: NB_A.id, folder: 'Beta' });
    expect(isNoteInNotebook(mismatchedText, 'Alpha', NOTEBOOKS)).toBe(true);
  });

  it('counts notes belonging to a notebook', () => {
    const notes = [
      makeNote({ id: '1', notebookId: NB_A.id }),
      makeNote({ id: '2', notebookId: NB_A.id }),
      makeNote({ id: '3', notebookId: NB_B.id, folder: 'Beta' }),
      makeNote({ id: '4', notebookId: null, folder: 'Unfiled' }),
    ];
    expect(countNotesInNotebook(notes, NB_A)).toBe(2);
    expect(countNotesInNotebook(notes, NB_B)).toBe(1);
  });
});

describe('isNoteInStructuralView', () => {
  it('scopes folder views strictly to their own notebook', () => {
    const inA = makeNote({ id: 'a1' });
    const inB = makeNote({ id: 'b1', notebookId: NB_B.id, folder: 'Beta' });
    const unfiled = makeNote({ id: 'u1', notebookId: null, folder: 'Unfiled' });
    expect(isNoteInStructuralView(inA, 'folder:Alpha', { notebooks: NOTEBOOKS })).toBe(true);
    expect(isNoteInStructuralView(inB, 'folder:Alpha', { notebooks: NOTEBOOKS })).toBe(false);
    expect(isNoteInStructuralView(unfiled, 'folder:Alpha', { notebooks: NOTEBOOKS })).toBe(false);
    expect(isNoteInStructuralView(unfiled, 'unfiled', { notebooks: NOTEBOOKS })).toBe(true);
  });

  it('handles archive, pinned, and daily views', () => {
    const archived = makeNote({ id: 'x', archived: true });
    expect(isNoteInStructuralView(archived, 'archive')).toBe(true);
    expect(isNoteInStructuralView(archived, 'all')).toBe(false);
    expect(isNoteInStructuralView(makeNote({ id: 'p', pinned: true }), 'pinned')).toBe(true);
    expect(isNoteInStructuralView(makeNote({ id: 'd', type: 'Daily' }), 'daily')).toBe(true);
  });
});

describe('filterAndSortNotes', () => {
  it('filters by notebook and applies search without touching other notebooks', () => {
    const notes = [
      makeNote({ id: '1', title: 'Alpha One', updatedAt: 300 }),
      makeNote({ id: '2', title: 'Alpha Two', content: 'search-me', updatedAt: 200 }),
      makeNote({ id: '3', title: 'Beta One', notebookId: NB_B.id, folder: 'Beta' }),
    ];
    const res = filterAndSortNotes(notes, {
      view: 'folder:Alpha',
      notebooks: NOTEBOOKS,
      searchQuery: 'search',
    });
    expect(res.map((n) => n.id)).toEqual(['2']);
  });
});

describe('resolveViewActiveNoteId', () => {
  const noteA = makeNote({ id: 'note-a', title: 'Note A' });
  const noteA2 = makeNote({ id: 'note-a2', title: 'Note A2', updatedAt: 50 });
  const noteB = makeNote({ id: 'note-b', notebookId: NB_B.id, folder: 'Beta' });
  const allNotes = [noteB, noteA, noteA2];

  it('returns null when entering an empty notebook from another notebook (no leak)', () => {
    const id = resolveViewActiveNoteId({
      view: 'folder:Beta',
      currentActiveId: 'note-a',
      notes: [noteA],
      notebooks: NOTEBOOKS,
    });
    expect(id).toBeNull();
  });

  it('keeps the current note when it belongs to the target view', () => {
    const id = resolveViewActiveNoteId({
      view: 'folder:Alpha',
      currentActiveId: 'note-a2',
      notes: allNotes,
      notebooks: NOTEBOOKS,
    });
    expect(id).toBe('note-a2');
  });

  it('restores the remembered note for a view when switching back', () => {
    const id = resolveViewActiveNoteId({
      view: 'folder:Alpha',
      currentActiveId: null,
      rememberedByView: { 'folder:Alpha': 'note-a2' },
      notes: allNotes,
      notebooks: NOTEBOOKS,
    });
    expect(id).toBe('note-a2');
  });

  it('falls back to the first sorted note in view when nothing is remembered', () => {
    const id = resolveViewActiveNoteId({
      view: 'folder:Alpha',
      currentActiveId: 'note-b',
      notes: allNotes,
      notebooks: NOTEBOOKS,
      sortBy: 'updated',
    });
    // noteA has updatedAt 100, noteA2 has 50; 'note-b' belongs to Beta.
    expect(id).toBe('note-a');
  });
});

describe('getViewDisplayTitle', () => {
  it('returns friendly labels for folders, unfiled, and smart views', () => {
    expect(getViewDisplayTitle('folder:Work Notes')).toBe('Work Notes');
    expect(getViewDisplayTitle('unfiled')).toBe('Unfiled');
    expect(getViewDisplayTitle('all')).toBe('All Notes');
    expect(getViewDisplayTitle('smart:recent')).toBe('Recent (7d)');
    expect(getViewDisplayTitle('smart:tasks')).toBe('Has Open Tasks');
  });
});

describe('resolveViewAfterMove', () => {
  it('follows the moved note out of notebook-like views', () => {
    expect(resolveViewAfterMove('folder:Alpha', 'Beta')).toBe('folder:Beta');
    expect(resolveViewAfterMove('folder:Alpha', 'Unfiled')).toBe('unfiled');
    expect(resolveViewAfterMove('unfiled', 'Beta')).toBe('folder:Beta');
    expect(resolveViewAfterMove('all', 'Beta')).toBe('folder:Beta');
  });

  it('keeps the current view when the note would stay in its list', () => {
    expect(resolveViewAfterMove('daily', 'Beta')).toBeNull();
    expect(resolveViewAfterMove('pinned', 'Unfiled')).toBeNull();
    expect(resolveViewAfterMove('smart:recent', 'Beta')).toBeNull();
    expect(resolveViewAfterMove('archive', 'Beta')).toBeNull();
    expect(resolveViewAfterMove('database', 'Beta')).toBeNull();
  });
});

describe('getMoveTargets', () => {
  const notes = [
    makeNote({ id: '1', notebookId: NB_A.id, folder: 'Alpha' }),
    makeNote({ id: '2', notebookId: NB_A.id, folder: 'Alpha' }),
    makeNote({ id: '3', notebookId: NB_B.id, folder: 'Beta' }),
    makeNote({ id: '4', notebookId: null, folder: 'Unfiled' }),
  ];

  it('lists Unfiled first, then notebooks, each with its count', () => {
    const targets = getMoveTargets({ notebooks: NOTEBOOKS, notes, currentFolder: 'Alpha' });
    expect(targets.map((t) => t.folder)).toEqual(['Unfiled', 'Alpha', 'Beta']);
    expect(targets.map((t) => t.count)).toEqual([1, 2, 1]);
  });

  it('marks only the current location', () => {
    const targets = getMoveTargets({ notebooks: NOTEBOOKS, notes, currentFolder: 'Beta' });
    expect(targets.filter((t) => t.current).map((t) => t.folder)).toEqual(['Beta']);
    const unfiled = getMoveTargets({ notebooks: NOTEBOOKS, notes, currentFolder: 'Unfiled' });
    expect(unfiled.filter((t) => t.current).map((t) => t.folder)).toEqual(['Unfiled']);
  });
});
