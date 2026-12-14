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
  NoteType,
  TranscriptSegment,
  WorkspaceView,
} from '@/lib/types';
import {
  enqueueNotePatch,
  flushOfflineQueue,
  getOfflineQueueCount,
} from '@/lib/offlineQueue';

const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

export const FOLIO_CLIENT_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `folio-${Math.random().toString(36).slice(2)}-${Date.now()}`;

interface WorkspaceState {
  loading: boolean;
  dbConnected: boolean;
  dbError: string | null;
  saving: boolean;
  isOffline: boolean;
  offlineQueueCount: number;

  user: AuthUser | null;
  notebooks: Notebook[];
  notes: Note[];
  aiConfig: AiConfig;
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

  hydrate: () => Promise<void>;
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

  saveAiConfig: (cfg: AiConfig) => Promise<boolean>;
  addRecipe: (name: string, prompt: string) => Promise<boolean>;
  deleteRecipe: (id: string) => Promise<void>;
  addNotebook: (name: string) => Promise<Notebook | null>;
  deleteNotebook: (id: string) => Promise<void>;

  createNote: (
    opts?: Partial<Pick<Note, 'title' | 'folder' | 'type' | 'content' | 'tags' | 'properties'>>
  ) => Promise<Note | null>;
  openOrCreateDailyNote: (dateIso?: string) => Promise<void>;
  updateNote: (id: string, patch: Partial<Note>, immediate?: boolean) => void;
  toggleTaskInNote: (noteId: string, lineIndex: number) => void;
  saveSnapshot: (noteId: string, reason: string) => Promise<boolean>;
  restoreSnapshot: (noteId: string, snapshotId: string) => Promise<boolean>;
  addTranscriptSegments: (noteId: string, segments: TranscriptSegment[]) => void;
  updateTranscriptSegment: (
    noteId: string,
    segmentId: string,
    patch: { speaker?: string; text?: string }
  ) => Promise<boolean>;
  markNoteHasAudio: (noteId: string) => void;
  deleteNote: (id: string) => Promise<void>;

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

async function patchNoteOnServer(id: string, patch: Partial<Note>): Promise<boolean> {
  const res = await fetch(`/api/notes/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-folio-client-id': FOLIO_CLIENT_ID },
    body: JSON.stringify({
      title: patch.title,
      folder: patch.folder,
      type: patch.type,
      content: patch.content,
      tags: patch.tags,
      properties: patch.properties,
      pinned: patch.pinned,
      archived: patch.archived,
      isPrivate: patch.isPrivate,
    }),
  });
  return res.ok;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  loading: true,
  dbConnected: false,
  dbError: null,
  saving: false,
  isOffline: false,
  offlineQueueCount: 0,

  user: null,
  notebooks: [],
  notes: [],
  aiConfig: { ...EMPTY_AI_CONFIG },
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

  hydrate: async () => {
    set({ loading: true, dbError: null });
    try {
      const savedTheme =
        typeof window !== 'undefined' ? window.localStorage.getItem('folio-theme') : null;
      const darkMode = savedTheme === 'dark';

      // Flush any queued offline patches before loading fresh state
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        await flushOfflineQueue().catch(() => {});
      }

      const res = await fetch('/api/workspace', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data.dbConnected) {
        set({
          loading: false,
          dbConnected: false,
          dbError: data.error || 'Could not connect to workspace storage.',
          darkMode,
          offlineQueueCount: getOfflineQueueCount(),
        });
        return;
      }

      const notes: Note[] = data.notes || [];
      const currentActive = get().activeNoteId;
      const validActive =
        currentActive && notes.some((n) => n.id === currentActive)
          ? currentActive
          : notes.find((n) => !n.archived)?.id ?? null;

      set({
        loading: false,
        dbConnected: true,
        dbError: null,
        user: data.user || null,
        notebooks: data.notebooks || [],
        notes,
        aiConfig: data.aiConfig || { ...EMPTY_AI_CONFIG },
        recipes: data.recipes || [],
        proposals: data.proposals || [],
        calendarEvents: data.calendarEvents || [],
        aiMessages: Array.isArray(data.aiMessages) ? data.aiMessages : [],
        aiChatSummary: typeof data.aiChatSummary === 'string' ? data.aiChatSummary : '',
        aiCompactedCount: Number(data.aiCompactedCount || 0),
        activeNoteId: validActive,
        darkMode,
        isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
        offlineQueueCount: getOfflineQueueCount(),
      });
    } catch (err) {
      set({
        loading: false,
        dbConnected: false,
        dbError: err instanceof Error ? err.message : 'Failed to load workspace.',
        isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : true,
        offlineQueueCount: getOfflineQueueCount(),
      });
    }
  },

  syncFromServer: async () => {
    try {
      const res = await fetch('/api/workspace', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data.dbConnected) return;

      const serverNotes: Note[] = data.notes || [];
      set((state) => {
        const localById = new Map(state.notes.map((n) => [n.id, n]));
        const mergedNotes = serverNotes.map((sn) => {
          if (pendingTimers.has(sn.id)) {
            const local = localById.get(sn.id);
            if (local) return local;
          }
          return sn;
        });
        const validActive =
          state.activeNoteId && mergedNotes.some((n) => n.id === state.activeNoteId)
            ? state.activeNoteId
            : mergedNotes.find((n) => !n.archived)?.id ?? null;

        const isStreamingAi = state.aiMessages.some((m) => m.streaming);
        return {
          dbConnected: true,
          user: data.user || state.user,
          notebooks: data.notebooks || [],
          notes: mergedNotes,
          aiConfig: data.aiConfig || state.aiConfig,
          recipes: data.recipes || [],
          proposals: data.proposals || [],
          calendarEvents: data.calendarEvents || [],
          aiMessages:
            !isStreamingAi && Array.isArray(data.aiMessages)
              ? data.aiMessages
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
    const result = await flushOfflineQueue();
    set({ offlineQueueCount: result.remaining });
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

  saveAiConfig: async (cfg) => {
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg),
      });
      if (!res.ok) return false;
      const saved = (await res.json()) as AiConfig;
      set({ aiConfig: saved });
      return true;
    } catch {
      return false;
    }
  },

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
    const target = get().notebooks.find((n) => n.id === id);
    set((s) => ({
      notebooks: s.notebooks.filter((n) => n.id !== id),
      notes: s.notes.map((n) =>
        n.notebookId === id ? { ...n, notebookId: null, folder: 'Unfiled' } : n
      ),
      view: target && s.view === `folder:${target.name}` ? 'all' : s.view,
    }));
    await fetch(`/api/notebooks/${id}`, { method: 'DELETE' }).catch(() => {});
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
    set((s) => ({
      notes: s.notes.map((n) => (n.id === id ? { ...n, ...patch, updatedAt: Date.now() } : n)),
      saving: true,
    }));

    const existingTimer = pendingTimers.get(id);
    if (existingTimer) clearTimeout(existingTimer);

    const runSave = async () => {
      pendingTimers.delete(id);
      const current = get().notes.find((n) => n.id === id);
      if (!current) {
        set({ saving: false });
        return;
      }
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
      } finally {
        set({ saving: false });
      }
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

  saveSnapshot: async (noteId, reason) => {
    try {
      const res = await fetch(`/api/notes/${noteId}/snapshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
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

  restoreSnapshot: async (noteId, snapshotId) => {
    try {
      const res = await fetch(`/api/notes/${noteId}/snapshots/${snapshotId}/restore`, {
        method: 'POST',
      });
      if (!res.ok) return false;
      const restored = (await res.json()) as { title: string; content: string; updatedAt: number };
      set((s) => ({
        notes: s.notes.map((n) =>
          n.id === noteId
            ? { ...n, title: restored.title, content: restored.content, updatedAt: restored.updatedAt }
            : n
        ),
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  markNoteHasAudio: (noteId) =>
    set((s) => ({
      notes: s.notes.map((n) => (n.id === noteId ? { ...n, hasAudio: true } : n)),
    })),

  deleteNote: async (id) => {
    const timer = pendingTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      pendingTimers.delete(id);
    }
    set((s) => {
      const remaining = s.notes.filter((n) => n.id !== id);
      return {
        notes: remaining,
        proposals: s.proposals.filter((p) => p.noteId !== id),
        activeNoteId: s.activeNoteId === id ? remaining.find((n) => !n.archived)?.id ?? null : s.activeNoteId,
      };
    });
    await fetch(`/api/notes/${id}`, { method: 'DELETE', headers: { 'x-folio-client-id': FOLIO_CLIENT_ID } }).catch(() => {});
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
      await get().hydrate();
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
      const data = await res.json();
      if (!res.ok) return { ok: false, error: data.error || 'Registration failed.' };
      set({ activeNoteId: null, aiMessages: [], aiChatSummary: '', aiCompactedCount: 0 });
      await get().hydrate();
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
      const data = await res.json();
      if (!res.ok) return { ok: false, error: data.error || 'Sign in failed.' };
      set({ activeNoteId: null, aiMessages: [] });
      await get().hydrate();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error during sign in.' };
    }
  },

  authLogout: async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    set({ activeNoteId: null, aiMessages: [], aiChatSummary: '', aiCompactedCount: 0 });
    await get().hydrate();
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
      set({
        notebooks: [],
        notes: [],
        recipes: [],
        proposals: [],
        calendarEvents: [],
        activeNoteId: null,
        view: 'all',
        activeTag: null,
        aiMessages: [],
        aiChatSummary: '',
        aiCompactedCount: 0,
        enhanceDraft: null,
      });
      return true;
    } catch {
      return false;
    }
  },
}));
