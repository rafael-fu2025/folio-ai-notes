import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FOLIO_CLIENT_ID, useWorkspaceStore } from '@/store/useWorkspaceStore';
import type { Note, Notebook } from '@/lib/types';

const NB_A: Notebook = { id: '11111111-1111-1111-1111-111111111111', name: 'Alpha', createdAt: 1 };
const NB_B: Notebook = { id: '22222222-2222-2222-2222-222222222222', name: 'Beta', createdAt: 2 };

function makeNote(id: string, nb: Notebook | null, extra: Partial<Note> = {}): Note {
  return {
    id,
    title: `Note ${id}`,
    notebookId: nb?.id ?? null,
    folder: nb?.name ?? 'Unfiled',
    type: 'Note',
    properties: {},
    tags: [],
    pinned: false,
    archived: false,
    hasTranscript: false,
    transcript: [],
    snapshots: [],
    createdAt: 1,
    updatedAt: 1,
    content: `body of ${id}`,
    ...extra,
  };
}

const NOTE_A1 = makeNote('a1111111-0000-0000-0000-000000000001', NB_A);
const NOTE_A2 = makeNote('a1111111-0000-0000-0000-000000000002', NB_A, { title: 'Second Alpha' });
const NOTE_B1 = makeNote('b2222222-0000-0000-0000-000000000001', NB_B);

function okJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('notebook store behaviors (view scoping & note preservation)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useWorkspaceStore.setState({
      loading: false,
      dbConnected: true,
      notebooks: [NB_A, NB_B],
      notes: [NOTE_A1, NOTE_A2, NOTE_B1],
      activeNoteId: NOTE_A1.id,
      view: 'folder:Alpha',
      activeTag: null,
      searchQuery: '',
      sortBy: 'updated',
      saving: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('creating a new notebook opens it without moving or displaying the previously open note', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u === '/api/notebooks' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        return okJson({ id: '33333333-3333-3333-3333-333333333333', name: body.name, createdAt: 3 }, 201);
      }
      throw new Error(`Unexpected fetch: ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await useWorkspaceStore.getState().addNotebook('Gamma');
    expect(res.ok).toBe(true);

    const s = useWorkspaceStore.getState();
    expect(s.view).toBe('folder:Gamma');
    expect(s.activeNoteId).toBeNull(); // empty new notebook shows empty editor
    expect(s.notes).toHaveLength(3); // zero notes removed
    expect(s.notes.find((n) => n.id === NOTE_A1.id)?.notebookId).toBe(NB_A.id);
    expect(s.notes.find((n) => n.id === NOTE_A1.id)?.folder).toBe('Alpha');
  });

  it('switching back to the previous notebook restores its last open note', async () => {
    const res = await useWorkspaceStore.getState().addNotebook('Gamma', {
      switchToView: false,
    });
    expect(res.ok).toBe(true);
    // switchToView: false keeps the current note open
    expect(useWorkspaceStore.getState().view).toBe('folder:Alpha');
    expect(useWorkspaceStore.getState().activeNoteId).toBe(NOTE_A1.id);

    useWorkspaceStore.getState().setActiveNoteId(NOTE_A2.id);
    expect(useWorkspaceStore.getState().activeNoteId).toBe(NOTE_A2.id);

    // Switch to Beta, then back to Alpha -> remembers Note A2
    useWorkspaceStore.getState().setView('folder:Beta');
    expect(useWorkspaceStore.getState().activeNoteId).toBe(NOTE_B1.id);
    useWorkspaceStore.getState().setView('folder:Alpha');
    expect(useWorkspaceStore.getState().activeNoteId).toBe(NOTE_A2.id);
  });

  it('adding a notebook with moveNoteId moves ONLY that note and opens the notebook with it active', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u === '/api/notebooks' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        return okJson({ id: '33333333-3333-3333-3333-333333333333', name: body.name, createdAt: 3 }, 201);
      }
      if (u === `/api/notes/${NOTE_A1.id}` && init?.method === 'PATCH') {
        expect(init.headers).toMatchObject({ 'x-folio-client-id': FOLIO_CLIENT_ID });
        return okJson({
          id: NOTE_A1.id,
          notebookId: '33333333-3333-3333-3333-333333333333',
          folder: 'Gamma',
          updatedAt: 99,
        });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await useWorkspaceStore
      .getState()
      .addNotebook('Gamma', { moveNoteId: NOTE_A1.id, switchToView: true });
    expect(res.ok).toBe(true);
    await vi.waitFor(() => {
      expect(useWorkspaceStore.getState().notes.find((n) => n.id === NOTE_A1.id)?.notebookId).toBe(
        '33333333-3333-3333-3333-333333333333'
      );
    });

    const s = useWorkspaceStore.getState();
    expect(s.notes).toHaveLength(3);
    expect(s.view).toBe('folder:Gamma');
    expect(s.activeNoteId).toBe(NOTE_A1.id);
    // Note A2 stays in Alpha
    expect(s.notes.find((n) => n.id === NOTE_A2.id)?.folder).toBe('Alpha');
  });

  it('createNote defaults to Unfiled when not inside a notebook view (not notebooks[0])', async () => {
    useWorkspaceStore.setState({ view: 'all' });
    const created = makeNote('cccccccc-0000-0000-0000-000000000001', null);
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === '/api/notes' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        expect(body.folder).toBe('Unfiled');
        return okJson({ ...created, folder: body.folder, notebookId: null }, 201);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const note = await useWorkspaceStore.getState().createNote({ title: 'Loose note' });
    expect(note).not.toBeNull();
    expect(useWorkspaceStore.getState().notes[0].folder).toBe('Unfiled');
    expect(useWorkspaceStore.getState().notes).toHaveLength(4);
  });

  it('updateNote keeps notebookId in sync when moving to a notebook or Unfiled', async () => {
    const fetchMock = vi.fn(async () =>
      okJson({
        id: NOTE_A1.id,
        notebookId: NB_B.id,
        folder: 'Beta',
        updatedAt: 100,
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    useWorkspaceStore.getState().updateNote(NOTE_A1.id, { folder: 'Beta' }, true);
    // Optimistic update sets notebookId immediately
    expect(useWorkspaceStore.getState().notes.find((n) => n.id === NOTE_A1.id)?.notebookId).toBe(NB_B.id);
    await vi.waitFor(() => {
      expect(useWorkspaceStore.getState().saving).toBe(false);
    });
    expect(useWorkspaceStore.getState().notes.find((n) => n.id === NOTE_A1.id)?.folder).toBe('Beta');
  });

  it('deleteNotebook moves all notes (including archived) to Unfiled and never deletes notes, and undo restores them', async () => {
    const archivedNote = makeNote('a1111111-0000-0000-0000-000000000003', NB_A, { archived: true });
    useWorkspaceStore.setState({
      notes: [NOTE_A1, NOTE_A2, archivedNote],
      view: 'folder:Alpha',
      activeNoteId: NOTE_A1.id,
    });
    vi.stubGlobal('fetch', vi.fn(async () => okJson({ ok: true })));

    const res = await useWorkspaceStore.getState().deleteNotebook(NB_A.id);
    expect(res.ok).toBe(true);

    let s = useWorkspaceStore.getState();
    expect(s.notebooks.map((n) => n.id)).toEqual([NB_B.id]);
    expect(s.notes).toHaveLength(3); // archived note is also preserved
    for (const n of s.notes) {
      expect(n.folder).toBe('Unfiled');
      expect(n.notebookId).toBeNull();
    }
    expect(s.view).toBe('all');

    // Undo within the deferred window restores notebook and placements
    const undone = useWorkspaceStore.getState().undoDeleteNotebook(NB_A.id);
    expect(undone).toBe(true);
    s = useWorkspaceStore.getState();
    expect(s.notebooks.map((n) => n.id)).toContain(NB_A.id);
    expect(s.notes.find((n) => n.id === NOTE_A1.id)?.folder).toBe('Alpha');
    expect(s.notes.find((n) => n.id === NOTE_A2.id)?.notebookId).toBe(NB_A.id);
  });

  it('renameNotebook updates notes, view, and notebookId without touching note content', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === `/api/notebooks/${NB_A.id}` && init?.method === 'PATCH') {
        return okJson({ id: NB_A.id, name: 'Alpha Renamed', createdAt: NB_A.createdAt });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await useWorkspaceStore.getState().renameNotebook(NB_A.id, 'Alpha Renamed');
    expect(res.ok).toBe(true);

    const s = useWorkspaceStore.getState();
    expect(s.notes).toHaveLength(3);
    expect(s.notes.find((n) => n.id === NOTE_A1.id)).toMatchObject({
      notebookId: NB_A.id,
      folder: 'Alpha Renamed',
      content: NOTE_A1.content,
    });
    expect(s.view).toBe('folder:Alpha Renamed');
    expect(s.notebooks.find((n) => n.id === NB_A.id)?.name).toBe('Alpha Renamed');
  });

  it('a tags-only update (tag rename/remove) leaves title, content and notebook untouched', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    // Node has no navigator.onLine; force the online save path so fetch is used.
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return okJson({ id: NOTE_A1.id, notebookId: NB_A.id, folder: 'Alpha', updatedAt: 100 });
      })
    );

    useWorkspaceStore.getState().updateNote(NOTE_A1.id, { tags: ['renamed'] }, true);

    const n = useWorkspaceStore.getState().notes.find((x) => x.id === NOTE_A1.id);
    expect(n?.tags).toEqual(['renamed']);
    expect(n?.title).toBe(NOTE_A1.title);
    expect(n?.content).toBe(NOTE_A1.content);
    expect(n?.notebookId).toBe(NB_A.id);

    await vi.waitFor(() => {
      expect(useWorkspaceStore.getState().saving).toBe(false);
    });
    // Saves send the full note; only the tags differ from before.
    const patch = calls.find((c) => c.url === `/api/notes/${NOTE_A1.id}`);
    expect(patch?.body.tags).toEqual(['renamed']);
    expect(patch?.body.content).toBe(NOTE_A1.content);
    expect(patch?.body.title).toBe(NOTE_A1.title);
    expect(patch?.body.folder).toBe('Alpha');
    expect(useWorkspaceStore.getState().notes).toHaveLength(3); // no note removed
  });

  it('moving a note to Unfiled via updateNote keeps the note and clears notebookId', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okJson({ id: NOTE_A1.id, notebookId: null, folder: 'Unfiled', updatedAt: 100 }))
    );

    useWorkspaceStore.getState().updateNote(NOTE_A1.id, { folder: 'Unfiled' }, true);

    const s = useWorkspaceStore.getState();
    expect(s.notes).toHaveLength(3);
    expect(s.notes.find((n) => n.id === NOTE_A1.id)).toMatchObject({
      notebookId: null,
      folder: 'Unfiled',
      content: NOTE_A1.content,
    });
    // Other notes stay in Alpha
    expect(s.notes.find((n) => n.id === NOTE_A2.id)?.notebookId).toBe(NB_A.id);
  });
});
