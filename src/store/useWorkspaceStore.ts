'use client';

import { create } from 'zustand';
import {
  ActionProposal,
  AiChatMessage,
  AiConfig,
  AiRecipe,
  AuthUser,
  CalendarEvent,
  EMPTY_AI_CONFIG,
  EnhanceBlock,
  Note,
  Notebook,
  NoteSnapshot,
  NoteType,
  TranscriptSegment,
  WorkspaceView,
} from '@/lib/types';
import {
  enqueueNotePatch,
  flushOfflineQueue,
  getOfflineQueueCount,
  getQueuedNoteIds,
} from '@/lib/offlineQueue';

const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightSaves = new Set<string>();
const inFlightByNote = new Map<string, Promise<void>>();
const DEFERRED_DELETE_MS = 6000;

interface PendingNoteDelete {
  note: Note;
  noteIndex: number;
  proposals: ActionProposal[];
  wasActive: boolean;
  timer: ReturnType<typeof setTimeout>;
  fired: boolean;
}
const pendingNoteDeletes = new Map<string, PendingNoteDelete>();

interface PendingNotebookDelete {
  notebook: Notebook;
  notebookIndex: number;
  affectedNotes: Array<{ id: string; notebookId: string | null; folder: string }>;
  previousView: WorkspaceView;
  timer: ReturnType<typeof setTimeout>;
  fired: boolean;
}
const pendingNotebookDeletes = new Map<string, PendingNotebookDelete>();

export const FOLIO_CLIENT_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `folio-${Math.random().toString(36).slice(2)}-${Date.now()}`;

export interface TranscriptionInfo {
  geminiConfigured: boolean;
  geminiModel: string;
  vocabulary: string;
  keyCount: number;
}

const EMPTY_TRANSCRIPTION: TranscriptionInfo = {
  geminiConfigured: false,
  geminiModel: 'gemini-transcribe-live-1',
  vocabulary: '',
  keyCount: 0,
};

function normalizeTranscriptionInfo(raw: unknown): TranscriptionInfo {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_TRANSCRIPTION };
  const r = raw as Record<string, unknown>;
  const geminiConfigured = Boolean(r.geminiConfigured);
  return {
    geminiConfigured,
    geminiModel:
      typeof r.geminiModel === 'string' && r.geminiModel.trim()
        ? r.geminiModel.trim()
        : EMPTY_TRANSCRIPTION.geminiModel,
    vocabulary: typeof r.vocabulary === 'string' ? r.vocabulary : '',
    keyCount: typeof r.keyCount === 'number' && Number.isFinite(r.keyCount) ? r.keyCount : 0,
  };
}

interface WorkspaceState {
  loading: boolean;
  authRequired: boolean;
  dbConnected: boolean;
  dbError: string | null;
  saving: boolean;
  isOffline: boolean;
  offlineQueueCount: number;

  user: AuthUser | null;
  notebooks: Notebook[];
  notes: Note[];
  aiConfig: AiConfig;
  transcription: TranscriptionInfo;
  recipes: AiRecipe[];
  calendarEvents: CalendarEvent[];
  activeNoteId: string | null;
  view: WorkspaceView;
  activeTag: string | null;
  searchQuery: string;
  sortBy: 'updated' | 'created' | 'title';
  editorMode: 'write' | 'split' | 'read';
  darkMode: boolean;
  aiMessages: AiChatMessage[];
  aiChatSummary: string;
  aiCompactedCount: number;
  aiScope: 'note' | 'meetings' | 'all';
  enhanceDraft: EnhanceBlock[] | null;
  proposals: ActionProposal[];

  hydrate: (opts?: { silent?: boolean }) => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  syncFromServer: () => Promise<void>;
  setOfflineStatus: (offline: boolean) => void;
  syncOfflineQueue: () => Promise<number>;

  setView: (view: WorkspaceView) => void;
  setActiveNoteId: (id: string | null) => void;
  setActiveTag: (tag: string | null) => void;
  setSearchQuery: (q: string) => void;
  setSortBy: (s: 'updated' | 'created' | 'title') => void;
  setEditorMode: (m: 'write' | 'split' | 'read') => void;
  toggleDarkMode: () => void;
  setAiScope: (scope: 'note' | 'meetings' | 'all') => void;

  addRecipe: (name: string, prompt: string) => Promise<boolean>;
  deleteRecipe: (id: string) => Promise<void>;
  addNotebook: (name: string) => Promise<Notebook | null>;
  deleteNotebook: (id: string) => Promise<void>;
  undoDeleteNotebook: (id: string) => boolean;

  createNote: (
    opts?: Partial<Pick<Note, 'title' | 'folder' | 'type' | 'content' | 'tags' | 'properties'>>
  ) => Promise<Note | null>;
  openOrCreateDailyNote: (dateIso?: string) => Promise<void>;
  updateNote: (id: string, patch: Partial<Note>, immediate?: boolean) => void;
  toggleTaskInNote: (noteId: string, lineIndex: number) => void;
  saveSnapshot: (
    noteId: string,
    reason: string,
    snapshot?: { title?: string; content?: string }
  ) => Promise<boolean>;
  renameSnapshot: (noteId: string, snapshotId: string, reason: string) => Promise<boolean>;
  deleteSnapshot: (noteId: string, snapshotId: string) => Promise<boolean>;
  restoreSnapshot: (noteId: string, snapshotId: string) => Promise<boolean>;
  addTranscriptSegments: (noteId: string, segments: TranscriptSegment[]) => void;
  updateTranscriptSegment: (
    noteId: string,
    segmentId: string,
    patch: { speaker?: string; text?: string }
  ) => Promise<boolean>;
  /** Apply user-approved transcript corrections in one batch. */
  applyTranscriptCorrections: (
    noteId: string,
    corrections: Array<{ segmentId: string; original: string; corrected: string }>
  ) => Promise<{
    ok: boolean;
    updatedCount: number;
    skipped: Array<{ segmentId: string; reason: string }>;
    error?: string;
  }>;
  deleteNote: (id: string) => Promise<void>;
  undoDeleteNote: (id: string) => boolean;
  upsertNoteFromServer: (note: Note) => void;
  removeNoteFromServer: (id: string) => void;

  clipWebPage: (url: string, folder?: string) => Promise<{ ok: boolean; note?: Note; error?: string }>;
  importFiles: (files: Array<{ name: string; content: string }>) => Promise<{ ok: boolean; count: number; error?: string }>;

  addCalendarEvent: (ev: {
    title: string;
    startTime: string;
    endTime?: string;
    location?: string;
    description?: string;
  }) => Promise<CalendarEvent | null>;
  importIcsCalendar: (icsText: string) => Promise<{ ok: boolean; count: number; error?: string }>;
  linkCalendarEventToNote: (eventId: string, noteId: string) => Promise<void>;
  updateCalendarEvent: (
    eventId: string,
    patch: {
      title?: string;
      startTime?: string;
      endTime?: string | null;
      location?: string | null;
      description?: string | null;
    }
  ) => Promise<{ ok: boolean; event?: CalendarEvent; error?: string }>;
  deleteCalendarEvent: (eventId: string) => Promise<void>;

  authRegister: (name: string, email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  authLogin: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  authLogout: () => Promise<void>;

  pushAiMessage: (msg: AiChatMessage) => void;
  updateLastAiMessage: (updater: (prev: AiChatMessage) => AiChatMessage) => void;
  setAiCompactedCount: (count: number) => void;
  clearAiMessages: () => Promise<void>;
  setEnhanceDraft: (draft: EnhanceBlock[] | null) => void;
  addProposals: (proposals: ActionProposal[]) => void;
  approveProposal: (id: string) => Promise<void>;
  dismissProposal: (id: string) => Promise<void>;
  clearWorkspace: () => Promise<boolean>;
}

function savingActive(): boolean {
  return pendingTimers.size > 0 || inFlightSaves.size > 0;
}

function hasPendingLocalChanges(noteId: string, queuedIds: Set<string>): boolean {
  return pendingTimers.has(noteId) || inFlightSaves.has(noteId) || queuedIds.has(noteId);
}

function notePatchPayload(patch: Partial<Note>) {
  return {
    title: patch.title,
    folder: patch.folder,
    type: patch.type,
    content: patch.content,
    tags: patch.tags,
    properties: patch.properties,
    pinned: patch.pinned,
    archived: patch.archived,
    isPrivate: patch.isPrivate,
  };
}

/**
 * Merge server notes with local state, preserving local copies that still have
 * unsaved/pending mutations and excluding notes/notebooks with deferred deletes.
 */
function mergeServerNotes(serverNotes: Note[], localNotes: Note[]): Note[] {
  const queued = new Set(getQueuedNoteIds());
  const localById = new Map(localNotes.map((n) => [n.id, n]));
  const merged: Note[] = [];

  for (const serverNote of serverNotes) {
    if (pendingNoteDeletes.has(serverNote.id)) continue;

    let note = serverNote;
    if (note.notebookId && pendingNotebookDeletes.has(note.notebookId)) {
      note = { ...note, notebookId: null, folder: 'Unfiled' };
    }

    if (hasPendingLocalChanges(note.id, queued)) {
      const local = localById.get(note.id);
      if (local) {
        const mappedLocal =
          local.notebookId && pendingNotebookDeletes.has(local.notebookId)
            ? { ...local, notebookId: null, folder: 'Unfiled' }
            : local;
        merged.push(mappedLocal);
        continue;
      }
    }
    merged.push(note);
  }

  return merged;
}

async function patchNoteOnServer(id: string, patch: Partial<Note>): Promise<boolean> {
  const res = await fetch(`/api/notes/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-folio-client-id': FOLIO_CLIENT_ID },
    body: JSON.stringify(notePatchPayload(patch)),
  });
  return res.ok;
}

/**
 * Run a note save while exposing its promise so callers can await in-flight
 * saves. Saves for the same note are serialized: a new save waits for the
 * previous one to settle so PATCHes can never race out of order.
 */
function trackInFlightSave(id: string, work: () => Promise<void>): Promise<void> {
  inFlightSaves.add(id);
  const previous = inFlightByNote.get(id);
  const promise = (previous ? previous.catch(() => undefined) : Promise.resolve())
    .then(work)
    .finally(() => {
      if (inFlightByNote.get(id) === promise) {
        inFlightByNote.delete(id);
        inFlightSaves.delete(id);
      }
      useWorkspaceStore.setState({ saving: savingActive() });
    });
  inFlightByNote.set(id, promise);
  return promise;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  loading: true,
  authRequired: false,
  dbConnected: false,
  dbError: null,
  saving: false,
  isOffline: false,
  offlineQueueCount: 0,

  user: null,
  notebooks: [],
  notes: [],
  aiConfig: { ...EMPTY_AI_CONFIG },
  transcription: { ...EMPTY_TRANSCRIPTION },
  recipes: [],
  calendarEvents: [],
  activeNoteId: null,
  view: 'all',
  activeTag: null,
  searchQuery: '',
  sortBy: 'updated',
  editorMode: 'write',
  darkMode: false,
  aiMessages: [],
  aiChatSummary: '',
  aiCompactedCount: 0,
  aiScope: 'note',
  enhanceDraft: null,
  proposals: [],

  hydrate: async (opts) => {
    const silent = Boolean(opts?.silent);
    const savedTheme =
      typeof window !== 'undefined' ? window.localStorage.getItem('folio-theme') : null;
    const darkMode = savedTheme === 'dark';

    if (!silent) {
      set({ loading: true, dbError: null, darkMode });
    } else {
      set({ dbError: null });
    }

    try {
      // Flush any queued offline patches/transcripts before loading fresh state
      if (typeof navigator === 'undefined' || navigator.onLine) {
        await flushOfflineQueue(FOLIO_CLIENT_ID).catch(() => {});
      }

      const res = await fetch('/api/workspace', { cache: 'no-store' });
      let data: Record<string, unknown> = {};
      try {
        data = (await res.json()) as Record<string, unknown>;
      } catch {
        data = {};
      }

      if (res.status === 401) {
        set({
          loading: false,
          authRequired: true,
          dbConnected: true,
          dbError: null,
          darkMode,
          user: null,
          notebooks: [],
          notes: [],
          aiConfig: { ...EMPTY_AI_CONFIG },
          transcription: { ...EMPTY_TRANSCRIPTION },
          recipes: [],
          proposals: [],
          calendarEvents: [],
          activeNoteId: null,
          aiMessages: [],
          aiChatSummary: '',
          aiCompactedCount: 0,
          enhanceDraft: null,
          isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
          offlineQueueCount: getOfflineQueueCount(),
        });
        return;
      }

      if (!res.ok || !data.dbConnected) {
        set({
          loading: false,
          dbConnected: silent ? get().dbConnected : false,
          dbError:
            typeof data.error === 'string' && data.error
              ? data.error
              : 'Could not connect to workspace storage.',
          darkMode,
          offlineQueueCount: getOfflineQueueCount(),
        });
        return;
      }

      const serverNotes = Array.isArray(data.notes) ? (data.notes as Note[]) : [];
      const state = get();
      const notes = mergeServerNotes(serverNotes, state.notes);
      const serverNotebooks = Array.isArray(data.notebooks)
        ? (data.notebooks as Notebook[])
        : [];
      const notebooks = serverNotebooks.filter((nb) => !pendingNotebookDeletes.has(nb.id));
      const serverProposals = Array.isArray(data.proposals)
        ? (data.proposals as ActionProposal[])
        : [];
      const proposals = serverProposals.filter((p) => !pendingNoteDeletes.has(p.noteId));

      const currentActive = state.activeNoteId;
      const validActive =
        currentActive && notes.some((n) => n.id === currentActive)
          ? currentActive
          : notes.find((n) => !n.archived)?.id ?? null;
      const isStreamingAi = state.aiMessages.some((m) => m.streaming);

      set({
        loading: false,
        authRequired: false,
        dbConnected: true,
        dbError: null,
        user: (data.user as AuthUser | null) || null,
        notebooks,
        notes,
        aiConfig: (data.aiConfig as AiConfig) || { ...EMPTY_AI_CONFIG },
        transcription: normalizeTranscriptionInfo(data.transcription),
        recipes: Array.isArray(data.recipes) ? (data.recipes as AiRecipe[]) : [],
        proposals,
        calendarEvents: Array.isArray(data.calendarEvents)
          ? (data.calendarEvents as CalendarEvent[])
          : [],
        aiMessages:
          !isStreamingAi && Array.isArray(data.aiMessages)
            ? (data.aiMessages as AiChatMessage[])
            : state.aiMessages,
        aiChatSummary:
          typeof data.aiChatSummary === 'string'
            ? data.aiChatSummary
            : state.aiChatSummary,
        aiCompactedCount: Number(data.aiCompactedCount || 0),
        activeNoteId: validActive,
        darkMode,
        isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
        offlineQueueCount: getOfflineQueueCount(),
      });
    } catch (err) {
      set({
        loading: false,
        dbConnected: silent ? get().dbConnected : false,
        dbError: err instanceof Error ? err.message : 'Failed to load workspace.',
        darkMode,
        isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : true,
        offlineQueueCount: getOfflineQueueCount(),
      });
    }
  },

  refreshWorkspace: async () => {
    await get().hydrate({ silent: true });
  },

  syncFromServer: async () => {
    try {
      const res = await fetch('/api/workspace', { cache: 'no-store' });
      if (res.status === 401) {
        set({
          loading: false,
          authRequired: true,
          dbConnected: true,
          dbError: null,
          user: null,
          notebooks: [],
          notes: [],
          aiConfig: { ...EMPTY_AI_CONFIG },
          transcription: { ...EMPTY_TRANSCRIPTION },
          recipes: [],
          proposals: [],
          calendarEvents: [],
          activeNoteId: null,
          aiMessages: [],
          aiChatSummary: '',
          aiCompactedCount: 0,
          enhanceDraft: null,
        });
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as Record<string, unknown>;
      if (!data.dbConnected) return;

      set((state) => {
        const serverNotes = Array.isArray(data.notes) ? (data.notes as Note[]) : [];
        const mergedNotes = mergeServerNotes(serverNotes, state.notes);
        const serverNotebooks = Array.isArray(data.notebooks)
          ? (data.notebooks as Notebook[])
          : [];
        const notebooks = serverNotebooks.filter((nb) => !pendingNotebookDeletes.has(nb.id));
        const serverProposals = Array.isArray(data.proposals)
          ? (data.proposals as ActionProposal[])
          : [];
        const proposals = serverProposals.filter((p) => !pendingNoteDeletes.has(p.noteId));

        const validActive =
          state.activeNoteId && mergedNotes.some((n) => n.id === state.activeNoteId)
            ? state.activeNoteId
            : mergedNotes.find((n) => !n.archived)?.id ?? null;

        const isStreamingAi = state.aiMessages.some((m) => m.streaming);
        return {
          dbConnected: true,
          authRequired: false,
          user: (data.user as AuthUser | null) || state.user,
          notebooks,
          notes: mergedNotes,
          aiConfig: (data.aiConfig as AiConfig) || state.aiConfig,
          transcription: data.transcription
            ? normalizeTranscriptionInfo(data.transcription)
            : state.transcription,
          recipes: Array.isArray(data.recipes) ? (data.recipes as AiRecipe[]) : [],
          proposals,
          calendarEvents: Array.isArray(data.calendarEvents)
            ? (data.calendarEvents as CalendarEvent[])
            : [],
          aiMessages:
            !isStreamingAi && Array.isArray(data.aiMessages)
              ? (data.aiMessages as AiChatMessage[])
              : state.aiMessages,
          aiChatSummary:
            typeof data.aiChatSummary === 'string'
              ? data.aiChatSummary
              : state.aiChatSummary,
          aiCompactedCount:
            typeof data.aiCompactedCount === 'number'
              ? data.aiCompactedCount
              : state.aiCompactedCount,
          activeNoteId: validActive,
        };
      });
    } catch {
      // ignore transient background sync errors
    }
  },

  setOfflineStatus: (isOffline) => set({ isOffline }),

  syncOfflineQueue: async () => {
    const result = await flushOfflineQueue(FOLIO_CLIENT_ID);
    set({ offlineQueueCount: result.remaining });
    if (result.flushed > 0) {
      await get().syncFromServer().catch(() => {});
    }
    return result.flushed;
  },

  setView: (view) => set({ view, activeTag: null }),
  setActiveNoteId: (activeNoteId) => set({ activeNoteId, enhanceDraft: null }),
  setActiveTag: (activeTag) => set({ activeTag }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSortBy: (sortBy) => set({ sortBy }),
  setEditorMode: (editorMode) => set({ editorMode }),
  toggleDarkMode: () =>
    set((s) => {
      const next = !s.darkMode;
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('folio-theme', next ? 'dark' : 'light');
      }
      return { darkMode: next };
    }),
  setAiScope: (aiScope) => set({ aiScope }),

  addRecipe: async (name, prompt) => {
    try {
      const res = await fetch('/api/recipes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, prompt }),
      });
      if (!res.ok) return false;
      const created = (await res.json()) as AiRecipe;
      set((s) => ({ recipes: [...s.recipes, created] }));
      return true;
    } catch {
      return false;
    }
  },

  deleteRecipe: async (id) => {
    set((s) => ({ recipes: s.recipes.filter((r) => r.id !== id) }));
    await fetch(`/api/recipes/${id}`, { method: 'DELETE' }).catch(() => {});
  },

  addNotebook: async (name) => {
    try {
      const res = await fetch('/api/notebooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) return null;
      const nb = (await res.json()) as Notebook;
      set((s) => ({
        notebooks: s.notebooks.some((x) => x.id === nb.id) ? s.notebooks : [...s.notebooks, nb],
      }));
      return nb;
    } catch {
      return null;
    }
  },

  deleteNotebook: async (id) => {
    const state = get();
    const notebookIndex = state.notebooks.findIndex((n) => n.id === id);
    if (notebookIndex === -1) {
      await fetch(`/api/notebooks/${id}`, {
        method: 'DELETE',
        headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
      }).catch(() => {});
      return;
    }

    const notebook = state.notebooks[notebookIndex];
    const affectedNotes = state.notes
      .filter((n) => n.notebookId === id || n.folder === notebook.name)
      .map((n) => ({ id: n.id, notebookId: n.notebookId, folder: n.folder }));
    const previousView = state.view;

    const existingPending = pendingNotebookDeletes.get(id);
    if (existingPending) clearTimeout(existingPending.timer);

    const entry: PendingNotebookDelete = {
      notebook,
      notebookIndex,
      affectedNotes,
      previousView,
      fired: false,
      timer: setTimeout(() => {
        const pending = pendingNotebookDeletes.get(id);
        if (!pending) return;
        pending.fired = true;
        void fetch(`/api/notebooks/${id}`, {
          method: 'DELETE',
          headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
        })
          .then((res) => {
            if (!res.ok && res.status !== 404) {
              console.warn(`[folio] Failed to delete notebook ${id}: HTTP ${res.status}`);
            }
          })
          .catch((err) => {
            console.warn(`[folio] Failed to delete notebook ${id}`, err);
          })
          .finally(() => {
            const current = pendingNotebookDeletes.get(id);
            if (current && current.fired) pendingNotebookDeletes.delete(id);
          });
      }, DEFERRED_DELETE_MS),
    };
    pendingNotebookDeletes.set(id, entry);

    set((s) => ({
      notebooks: s.notebooks.filter((n) => n.id !== id),
      notes: s.notes.map((n) =>
        n.notebookId === id || n.folder === notebook.name
          ? { ...n, notebookId: null, folder: 'Unfiled' }
          : n
      ),
      view: s.view === `folder:${notebook.name}` ? 'all' : s.view,
      saving: savingActive(),
    }));
  },

  undoDeleteNotebook: (id) => {
    const pending = pendingNotebookDeletes.get(id);
    if (!pending || pending.fired) return false;
    clearTimeout(pending.timer);
    pendingNotebookDeletes.delete(id);
    set((s) => {
      const notebooks = [...s.notebooks];
      if (!notebooks.some((n) => n.id === pending.notebook.id)) {
        const index = Math.max(0, Math.min(pending.notebookIndex, notebooks.length));
        notebooks.splice(index, 0, pending.notebook);
      }
      const affectedById = new Map(pending.affectedNotes.map((a) => [a.id, a]));
      const notes = s.notes.map((n) => {
        const original = affectedById.get(n.id);
        if (!original) return n;
        return { ...n, notebookId: original.notebookId, folder: original.folder };
      });
      const shouldRestoreView =
        pending.previousView === `folder:${pending.notebook.name}` && s.view === 'all';
      return {
        notebooks,
        notes,
        view: shouldRestoreView ? pending.previousView : s.view,
      };
    });
    return true;
  },

  createNote: async (opts) => {
    const state = get();
    const folder =
      opts?.folder ??
      (state.view.startsWith('folder:') ? state.view.slice(7) : state.notebooks[0]?.name ?? 'Unfiled');
    try {
      const res = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-folio-client-id': FOLIO_CLIENT_ID },
        body: JSON.stringify({
          title: opts?.title ?? '',
          folder,
          type: (opts?.type as NoteType) ?? 'Note',
          content: opts?.content ?? '',
          tags: opts?.tags ?? [],
          properties: opts?.properties ?? {},
          pinned: state.view === 'pinned',
        }),
      });
      if (!res.ok) return null;
      const note = (await res.json()) as Note;
      set((s) => ({
        notes: [note, ...s.notes],
        activeNoteId: note.id,
        view: ['tasks', 'graph', 'archive', 'calendar', 'database', 'whiteboard', 'study'].includes(s.view)
          ? 'all'
          : s.view,
        enhanceDraft: null,
      }));
      return note;
    } catch {
      return null;
    }
  },

  openOrCreateDailyNote: async (dateIsoOverride?: string) => {
    const state = get();
    const targetIso = dateIsoOverride || new Date().toISOString().slice(0, 10);
    const existing = state.notes.find(
      (n) => !n.archived && n.type === 'Daily' && n.properties.date === targetIso
    );
    if (existing) {
      set({ view: 'daily', activeNoteId: existing.id });
      return;
    }
    const [y, m, d] = targetIso.split('-').map(Number);
    const dateObj = new Date(y, (m || 1) - 1, d || 1);
    const label = dateObj.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const created = await get().createNote({
      title: `Daily Note — ${label}`,
      type: 'Daily',
      properties: { date: targetIso },
      tags: ['daily'],
      content: `## Focus\n- [ ] \n\n## Notes\n`,
    });
    if (created) {
      set({ view: 'daily', activeNoteId: created.id });
    }
  },

  updateNote: (id, patch, immediate = false) => {
    const hasContentChange = ['title', 'folder', 'type', 'content', 'tags', 'properties'].some(
      (key) => key in patch
    );
    set((s) => ({
      notes: s.notes.map((n) =>
        n.id === id
          ? { ...n, ...patch, updatedAt: hasContentChange ? Date.now() : n.updatedAt }
          : n
      ),
      saving: true,
    }));

    const existingTimer = pendingTimers.get(id);
    if (existingTimer) clearTimeout(existingTimer);

    const runSave = async () => {
      pendingTimers.delete(id);
      const current = get().notes.find((n) => n.id === id);
      if (!current) {
        set({ saving: savingActive() });
        return;
      }
      set({ saving: true });
      await trackInFlightSave(id, async () => {
        try {
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            const count = enqueueNotePatch(id, current);
            set({ isOffline: true, offlineQueueCount: count });
            return;
          }
          const ok = await patchNoteOnServer(id, current);
          if (!ok) {
            const count = enqueueNotePatch(id, current);
            set({ offlineQueueCount: count });
          }
        } catch {
          const count = enqueueNotePatch(id, current);
          set({ isOffline: true, offlineQueueCount: count });
        }
      });
    };

    if (immediate) {
      void runSave();
    } else {
      pendingTimers.set(id, setTimeout(runSave, 500));
    }
  },

  toggleTaskInNote: (noteId, lineIndex) => {
    const note = get().notes.find((n) => n.id === noteId);
    if (!note) return;
    const lines = note.content.split('\n');
    if (lines[lineIndex] === undefined) return;
    if (/^\s*[-*]\s+\[ \]/.test(lines[lineIndex])) {
      lines[lineIndex] = lines[lineIndex].replace(/\[ \]/, '[x]');
    } else if (/^\s*[-*]\s+\[[xX]\]/.test(lines[lineIndex])) {
      lines[lineIndex] = lines[lineIndex].replace(/\[[xX]\]/, '[ ]');
    } else {
      return;
    }
    get().updateNote(noteId, { content: lines.join('\n') }, true);
  },

  saveSnapshot: async (noteId, reason, snapshot) => {
    try {
      const res = await fetch(`/api/notes/${noteId}/snapshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason,
          ...(snapshot?.title !== undefined ? { title: snapshot.title } : {}),
          ...(snapshot?.content !== undefined ? { content: snapshot.content } : {}),
        }),
      });
      if (!res.ok) return false;
      const snap = await res.json();
      set((s) => ({
        notes: s.notes.map((n) =>
          n.id === noteId ? { ...n, snapshots: [snap, ...(n.snapshots || [])] } : n
        ),
      }));
      return true;
    } catch {
      return false;
    }
  },

  renameSnapshot: async (noteId, snapshotId, reason) => {
    try {
      const res = await fetch(`/api/notes/${noteId}/snapshots/${snapshotId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { id: string; reason: string };
      set((s) => ({
        notes: s.notes.map((n) =>
          n.id === noteId
            ? {
                ...n,
                snapshots: (n.snapshots || []).map((snap) =>
                  snap.id === snapshotId ? { ...snap, reason: data.reason } : snap
                ),
              }
            : n
        ),
      }));
      return true;
    } catch {
      return false;
    }
  },

  deleteSnapshot: async (noteId, snapshotId) => {
    try {
      const res = await fetch(`/api/notes/${noteId}/snapshots/${snapshotId}`, {
        method: 'DELETE',
      });
      if (!res.ok) return false;
      set((s) => ({
        notes: s.notes.map((n) =>
          n.id === noteId
            ? {
                ...n,
                snapshots: (n.snapshots || []).filter((snap) => snap.id !== snapshotId),
              }
            : n
        ),
      }));
      return true;
    } catch {
      return false;
    }
  },

  restoreSnapshot: async (noteId, snapshotId) => {
    try {
      await flushPendingSaves();
      const res = await fetch(`/api/notes/${noteId}/snapshots/${snapshotId}/restore`, {
        method: 'POST',
      });
      if (!res.ok) return false;
      const restored = (await res.json()) as {
        title: string;
        content: string;
        updatedAt: number;
        tags?: string[];
        properties?: Record<string, string>;
        type?: NoteType;
        notebookId?: string | null;
        folder?: string;
        pinned?: boolean;
        archived?: boolean;
        safetySnapshot?: NoteSnapshot;
      };
      set((s) => ({
        notes: s.notes.map((n) => {
          if (n.id !== noteId) return n;
          const updatedSnapshots = restored.safetySnapshot
            ? [restored.safetySnapshot, ...(n.snapshots || [])]
            : n.snapshots;
          return {
            ...n,
            title: restored.title,
            content: restored.content,
            updatedAt: restored.updatedAt,
            ...(restored.tags !== undefined ? { tags: restored.tags } : {}),
            ...(restored.properties !== undefined ? { properties: restored.properties } : {}),
            ...(restored.type !== undefined ? { type: restored.type } : {}),
            ...(restored.notebookId !== undefined ? { notebookId: restored.notebookId } : {}),
            ...(restored.folder !== undefined ? { folder: restored.folder } : {}),
            ...(restored.pinned !== undefined ? { pinned: restored.pinned } : {}),
            ...(restored.archived !== undefined ? { archived: restored.archived } : {}),
            snapshots: updatedSnapshots,
          };
        }),
      }));
      return true;
    } catch {
      return false;
    }
  },

  addTranscriptSegments: (noteId, segments) =>
    set((s) => ({
      notes: s.notes.map((n) =>
        n.id === noteId
          ? {
              ...n,
              hasTranscript: true,
              transcript: [...(n.transcript || []), ...segments],
              updatedAt: Date.now(),
            }
          : n
      ),
    })),

  updateTranscriptSegment: async (noteId, segmentId, patch) => {
    set((s) => ({
      notes: s.notes.map((n) =>
        n.id === noteId
          ? {
              ...n,
              transcript: (n.transcript || []).map((seg) =>
                seg.id === segmentId ? { ...seg, ...patch } : seg
              ),
            }
          : n
      ),
    }));
    try {
      const res = await fetch(`/api/notes/${noteId}/transcript/${segmentId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-folio-client-id': FOLIO_CLIENT_ID },
        body: JSON.stringify(patch),
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  applyTranscriptCorrections: async (noteId, corrections) => {
    try {
      const res = await fetch(`/api/notes/${noteId}/transcript`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-folio-client-id': FOLIO_CLIENT_ID },
        body: JSON.stringify({ corrections }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        updated?: Array<{ id: string; speaker: string; startMs: number; time: string; text: string }>;
        updatedCount?: number;
        skipped?: Array<{ segmentId: string; reason: string }>;
        error?: string;
      };
      if (!res.ok) {
        return {
          ok: false,
          updatedCount: 0,
          skipped: [],
          error: data.error || 'Could not apply transcript corrections.',
        };
      }
      const updated = Array.isArray(data.updated) ? data.updated : [];
      if (updated.length > 0) {
        set((s) => ({
          notes: s.notes.map((n) =>
            n.id === noteId
              ? {
                  ...n,
                  transcript: (n.transcript || []).map((seg) => {
                    const next = updated.find((u) => u.id === seg.id);
                    return next ? { ...seg, text: next.text } : seg;
                  }),
                  updatedAt: Date.now(),
                }
              : n
          ),
        }));
      }
      return {
        ok: true,
        updatedCount: Number(data.updatedCount ?? updated.length),
        skipped: Array.isArray(data.skipped) ? data.skipped : [],
      };
    } catch {
      return {
        ok: false,
        updatedCount: 0,
        skipped: [],
        error: 'Network error while applying transcript corrections.',
      };
    }
  },

  deleteNote: async (id) => {
    const timer = pendingTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      pendingTimers.delete(id);
    }

    const state = get();
    const noteIndex = state.notes.findIndex((n) => n.id === id);
    if (noteIndex === -1) {
      await fetch(`/api/notes/${id}`, {
        method: 'DELETE',
        headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
      }).catch(() => {});
      set({ saving: savingActive() });
      return;
    }

    const note = state.notes[noteIndex];
    const proposals = state.proposals.filter((p) => p.noteId === id);
    const wasActive = state.activeNoteId === id;
    const remaining = state.notes.filter((n) => n.id !== id);
    const nextActive = wasActive
      ? remaining.find((n) => !n.archived)?.id ?? null
      : state.activeNoteId;

    const existingPending = pendingNoteDeletes.get(id);
    if (existingPending) clearTimeout(existingPending.timer);

    const entry: PendingNoteDelete = {
      note,
      noteIndex,
      proposals,
      wasActive,
      fired: false,
      timer: setTimeout(() => {
        const pending = pendingNoteDeletes.get(id);
        if (!pending) return;
        pending.fired = true;
        void fetch(`/api/notes/${id}`, {
          method: 'DELETE',
          headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
        })
          .then((res) => {
            if (!res.ok && res.status !== 404) {
              console.warn(`[folio] Failed to delete note ${id}: HTTP ${res.status}`);
            }
          })
          .catch((err) => {
            console.warn(`[folio] Failed to delete note ${id}`, err);
          })
          .finally(() => {
            const current = pendingNoteDeletes.get(id);
            if (!current || !current.fired) return;
            pendingNoteDeletes.delete(id);
            // If a concurrent sync resurrected the note while DELETE was in flight, remove it again.
            if (get().notes.some((n) => n.id === id)) {
              set((s) => {
                const notes = s.notes.filter((n) => n.id !== id);
                return {
                  notes,
                  proposals: s.proposals.filter((p) => p.noteId !== id),
                  activeNoteId:
                    s.activeNoteId === id
                      ? notes.find((n) => !n.archived)?.id ?? null
                      : s.activeNoteId,
                };
              });
            }
          });
      }, DEFERRED_DELETE_MS),
    };
    pendingNoteDeletes.set(id, entry);

    set({
      notes: remaining,
      proposals: state.proposals.filter((p) => p.noteId !== id),
      activeNoteId: nextActive,
      saving: savingActive(),
    });
  },

  undoDeleteNote: (id) => {
    const pending = pendingNoteDeletes.get(id);
    if (!pending || pending.fired) return false;
    clearTimeout(pending.timer);
    pendingNoteDeletes.delete(id);
    set((s) => {
      if (s.notes.some((n) => n.id === id)) {
        return { activeNoteId: pending.wasActive ? id : s.activeNoteId };
      }
      const restored = [...s.notes];
      const index = Math.max(0, Math.min(pending.noteIndex, restored.length));
      restored.splice(index, 0, pending.note);
      const existingProposalIds = new Set(s.proposals.map((p) => p.id));
      const restoredProposals = pending.proposals.filter((p) => !existingProposalIds.has(p.id));
      return {
        notes: restored,
        proposals: [...restoredProposals, ...s.proposals],
        activeNoteId: pending.wasActive ? id : s.activeNoteId,
      };
    });
    return true;
  },

  upsertNoteFromServer: (note) => {
    if (!note || !note.id) return;
    if (pendingNoteDeletes.has(note.id)) return;
    const queued = new Set(getQueuedNoteIds());
    if (hasPendingLocalChanges(note.id, queued)) return;
    set((s) => {
      const incoming =
        note.notebookId && pendingNotebookDeletes.has(note.notebookId)
          ? { ...note, notebookId: null, folder: 'Unfiled' }
          : note;
      const exists = s.notes.some((n) => n.id === incoming.id);
      const notes = exists
        ? s.notes.map((n) => (n.id === incoming.id ? incoming : n))
        : [incoming, ...s.notes];
      const activeNoteId =
        s.activeNoteId && notes.some((n) => n.id === s.activeNoteId)
          ? s.activeNoteId
          : !incoming.archived
          ? incoming.id
          : s.activeNoteId;
      return { notes, activeNoteId };
    });
  },

  removeNoteFromServer: (id) => {
    if (pendingNoteDeletes.has(id)) return;
    const queued = new Set(getQueuedNoteIds());
    if (hasPendingLocalChanges(id, queued)) return;
    set((s) => {
      if (!s.notes.some((n) => n.id === id)) return {};
      const remaining = s.notes.filter((n) => n.id !== id);
      return {
        notes: remaining,
        proposals: s.proposals.filter((p) => p.noteId !== id),
        activeNoteId:
          s.activeNoteId === id ? remaining.find((n) => !n.archived)?.id ?? null : s.activeNoteId,
      };
    });
  },

  clipWebPage: async (url, folder) => {
    try {
      const res = await fetch('/api/clip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, folder }),
      });
      const data = await res.json();
      if (!res.ok || !data.note) {
        return { ok: false, error: data.error || 'Could not clip page.' };
      }
      const note = data.note as Note;
      set((s) => ({
        notes: [note, ...s.notes],
        activeNoteId: note.id,
        view: 'all',
        notebooks:
          note.notebookId && !s.notebooks.some((nb) => nb.id === note.notebookId)
            ? [...s.notebooks, { id: note.notebookId, name: note.folder, createdAt: Date.now() }]
            : s.notebooks,
      }));
      return { ok: true, note };
    } catch {
      return { ok: false, error: 'Network error while clipping page.' };
    }
  },

  importFiles: async (files) => {
    try {
      const res = await fetch('/api/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files }),
      });
      const data = await res.json();
      if (!res.ok) {
        return { ok: false, count: 0, error: data.error || 'Import failed.' };
      }
      await get().hydrate({ silent: true });
      return { ok: true, count: Number(data.importedCount || 0) };
    } catch {
      return { ok: false, count: 0, error: 'Network error while importing files.' };
    }
  },

  addCalendarEvent: async (ev) => {
    try {
      const res = await fetch('/api/calendar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ev),
      });
      const data = await res.json();
      if (!res.ok || !data.event) return null;
      const created = data.event as CalendarEvent;
      set((s) => ({
        calendarEvents: [...s.calendarEvents, created].sort((a, b) => a.startTime - b.startTime),
      }));
      return created;
    } catch {
      return null;
    }
  },

  importIcsCalendar: async (icsText) => {
    try {
      const res = await fetch('/api/calendar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ icsText }),
      });
      const data = await res.json();
      if (!res.ok) return { ok: false, count: 0, error: data.error || 'Could not import calendar.' };
      const added = (data.events || []) as CalendarEvent[];
      set((s) => ({
        calendarEvents: [...s.calendarEvents, ...added].sort((a, b) => a.startTime - b.startTime),
      }));
      return { ok: true, count: added.length };
    } catch {
      return { ok: false, count: 0, error: 'Network error while importing calendar.' };
    }
  },

  linkCalendarEventToNote: async (eventId, noteId) => {
    set((s) => ({
      calendarEvents: s.calendarEvents.map((ev) =>
        ev.id === eventId ? { ...ev, linkedNoteId: noteId } : ev
      ),
    }));
    await fetch(`/api/calendar/${eventId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ linkedNoteId: noteId }),
    }).catch(() => {});
  },

  updateCalendarEvent: async (eventId, patch) => {
    try {
      const res = await fetch(`/api/calendar/${eventId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => ({}))) as { event?: CalendarEvent; error?: string };
      if (!res.ok || !data.event) {
        return { ok: false, error: data.error || 'Could not update event.' };
      }
      const updated = data.event;
      set((s) => ({
        calendarEvents: s.calendarEvents
          .map((ev) => (ev.id === eventId ? updated : ev))
          .sort((a, b) => a.startTime - b.startTime),
      }));
      return { ok: true, event: updated };
    } catch {
      return { ok: false, error: 'Network error while updating event.' };
    }
  },

  deleteCalendarEvent: async (eventId) => {
    set((s) => ({
      calendarEvents: s.calendarEvents.filter((ev) => ev.id !== eventId),
    }));
    await fetch(`/api/calendar/${eventId}`, { method: 'DELETE' }).catch(() => {});
  },

  authRegister: async (name, email, password) => {
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: data.error || 'Registration failed.' };
      set({ activeNoteId: null, aiMessages: [], aiChatSummary: '', aiCompactedCount: 0 });
      await get().hydrate({ silent: true });
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error during registration.' };
    }
  },

  authLogin: async (email, password) => {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: data.error || 'Sign in failed.' };
      set({
        activeNoteId: null,
        aiMessages: [],
        aiChatSummary: '',
        aiCompactedCount: 0,
      });
      await get().hydrate({ silent: true });
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error during sign in.' };
    }
  },

  authLogout: async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    set({ activeNoteId: null, aiMessages: [], aiChatSummary: '', aiCompactedCount: 0 });
    await get().hydrate({ silent: true });
  },

  pushAiMessage: (msg) => set((s) => ({ aiMessages: [...s.aiMessages, msg] })),
  updateLastAiMessage: (updater) =>
    set((s) => {
      if (s.aiMessages.length === 0) return s;
      const copy = [...s.aiMessages];
      copy[copy.length - 1] = updater(copy[copy.length - 1]);
      return { aiMessages: copy };
    }),
  setAiCompactedCount: (count) => set({ aiCompactedCount: count }),
  clearAiMessages: async () => {
    set({ aiMessages: [], aiChatSummary: '', aiCompactedCount: 0 });
    await fetch('/api/ai/chat', {
      method: 'DELETE',
      headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
    }).catch(() => {});
  },
  setEnhanceDraft: (enhanceDraft) => set({ enhanceDraft }),
  addProposals: (newItems) => set((s) => ({ proposals: [...newItems, ...s.proposals] })),

  approveProposal: async (id) => {
    set((s) => ({
      proposals: s.proposals.map((p) => (p.id === id ? { ...p, status: 'approved' } : p)),
    }));
    await fetch(`/api/proposals/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved' }),
    }).catch(() => {});
  },

  dismissProposal: async (id) => {
    set((s) => ({ proposals: s.proposals.filter((p) => p.id !== id) }));
    await fetch(`/api/proposals/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'dismissed' }),
    }).catch(() => {});
  },

  clearWorkspace: async () => {
    try {
      const res = await fetch('/api/workspace', { method: 'DELETE' });
      if (!res.ok) return false;
      for (const timer of Array.from(pendingTimers.values())) clearTimeout(timer);
      pendingTimers.clear();
      for (const pending of Array.from(pendingNoteDeletes.values())) clearTimeout(pending.timer);
      pendingNoteDeletes.clear();
      for (const pending of Array.from(pendingNotebookDeletes.values())) clearTimeout(pending.timer);
      pendingNotebookDeletes.clear();
      inFlightSaves.clear();
      inFlightByNote.clear();
      set({
        notebooks: [],
        notes: [],
        recipes: [],
        proposals: [],
        calendarEvents: [],
        activeNoteId: null,
        view: 'all',
        activeTag: null,
        searchQuery: '',
        sortBy: 'updated',
        editorMode: 'write',
        aiMessages: [],
        aiChatSummary: '',
        aiCompactedCount: 0,
        enhanceDraft: null,
        saving: false,
      });
      return true;
    } catch {
      return false;
    }
  },
}));

/**
 * Flush debounced note saves and wait for them to reach the server. Called
 * before AI requests so the model reads and edits the latest note content.
 */
export async function flushPendingSaves(): Promise<void> {
  const state = useWorkspaceStore.getState();
  const ids = Array.from(pendingTimers.keys());
  for (const id of ids) {
    const timer = pendingTimers.get(id);
    if (timer) clearTimeout(timer);
    pendingTimers.delete(id);
  }

  const flushes = ids.map(async (id) => {
    const note = state.notes.find((n) => n.id === id);
    if (!note) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const count = enqueueNotePatch(id, note);
      useWorkspaceStore.setState({ offlineQueueCount: count, isOffline: true });
      return;
    }
    await trackInFlightSave(id, async () => {
      try {
        const ok = await patchNoteOnServer(id, note);
        if (!ok) {
          const count = enqueueNotePatch(id, note);
          useWorkspaceStore.setState({ offlineQueueCount: count });
        }
      } catch {
        const count = enqueueNotePatch(id, note);
        useWorkspaceStore.setState({ isOffline: true, offlineQueueCount: count });
      }
    });
  });

  // Also wait for saves that were already in flight before this flush started.
  await Promise.all([...flushes, ...Array.from(inFlightByNote.values())]);
  useWorkspaceStore.setState({ saving: savingActive() });
}

/**
 * Best-effort synchronous flush of debounced note saves for page teardown.
 * Uses fetch keepalive PATCH (sendBeacon cannot issue PATCH requests).
 */
export function flushPendingSavesSync(): void {
  if (pendingTimers.size === 0) return;
  const state = useWorkspaceStore.getState();
  let enqueued = false;

  for (const [id, timer] of Array.from(pendingTimers.entries())) {
    clearTimeout(timer);
    pendingTimers.delete(id);
    const note = state.notes.find((n) => n.id === id);
    if (!note) continue;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const count = enqueueNotePatch(id, note);
      enqueued = true;
      useWorkspaceStore.setState({ offlineQueueCount: count, isOffline: true });
      continue;
    }

    try {
      void fetch(`/api/notes/${id}`, {
        method: 'PATCH',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', 'x-folio-client-id': FOLIO_CLIENT_ID },
        body: JSON.stringify(notePatchPayload(note)),
      }).catch(() => {});
    } catch {
      // ignore teardown errors
    }
  }

  useWorkspaceStore.setState({
    saving: savingActive(),
    ...(enqueued ? { offlineQueueCount: getOfflineQueueCount() } : {}),
  });
}
