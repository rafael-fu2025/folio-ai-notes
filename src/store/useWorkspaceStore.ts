'use client';

import { create } from 'zustand';
import {
  ActionProposal,
  AiChatMessage,
  AiConfig,
  AiRecipe,
  EMPTY_AI_CONFIG,
  EnhanceBlock,
  Note,
  Notebook,
  NoteType,
  TranscriptSegment,
  WorkspaceView,
} from '@/lib/types';

const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

interface WorkspaceState {
  loading: boolean;
  dbConnected: boolean;
  dbError: string | null;
  saving: boolean;

  notebooks: Notebook[];
  notes: Note[];
  aiConfig: AiConfig;
  recipes: AiRecipe[];
  activeNoteId: string | null;
  view: WorkspaceView;
  activeTag: string | null;
  searchQuery: string;
  sortBy: 'updated' | 'created' | 'title';
  editorMode: 'write' | 'split' | 'read';
  darkMode: boolean;
  aiMessages: AiChatMessage[];
  aiScope: 'note' | 'all';
  enhanceDraft: EnhanceBlock[] | null;
  proposals: ActionProposal[];

  hydrate: () => Promise<void>;
  setView: (view: WorkspaceView) => void;
  setActiveNoteId: (id: string | null) => void;
  setActiveTag: (tag: string | null) => void;
  setSearchQuery: (q: string) => void;
  setSortBy: (s: 'updated' | 'created' | 'title') => void;
  setEditorMode: (m: 'write' | 'split' | 'read') => void;
  toggleDarkMode: () => void;
  setAiScope: (scope: 'note' | 'all') => void;

  saveAiConfig: (cfg: AiConfig) => Promise<boolean>;
  addRecipe: (name: string, prompt: string) => Promise<boolean>;
  deleteRecipe: (id: string) => Promise<void>;
  addNotebook: (name: string) => Promise<Notebook | null>;
  deleteNotebook: (id: string) => Promise<void>;

  createNote: (
    opts?: Partial<Pick<Note, 'title' | 'folder' | 'type' | 'content' | 'tags' | 'properties'>>
  ) => Promise<Note | null>;
  openOrCreateDailyNote: () => Promise<void>;
  updateNote: (id: string, patch: Partial<Note>, immediate?: boolean) => void;
  toggleTaskInNote: (noteId: string, lineIndex: number) => void;
  saveSnapshot: (noteId: string, reason: string) => Promise<boolean>;
  restoreSnapshot: (noteId: string, snapshotId: string) => Promise<boolean>;
  addTranscriptSegments: (noteId: string, segments: TranscriptSegment[]) => void;
  deleteNote: (id: string) => Promise<void>;

  pushAiMessage: (msg: AiChatMessage) => void;
  clearAiMessages: () => void;
  setEnhanceDraft: (draft: EnhanceBlock[] | null) => void;
  addProposals: (proposals: ActionProposal[]) => void;
  approveProposal: (id: string) => Promise<void>;
  dismissProposal: (id: string) => Promise<void>;
  clearWorkspace: () => Promise<boolean>;
}

async function patchNoteOnServer(id: string, patch: Partial<Note>) {
  await fetch(`/api/notes/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: patch.title,
      folder: patch.folder,
      type: patch.type,
      content: patch.content,
      tags: patch.tags,
      properties: patch.properties,
      pinned: patch.pinned,
      archived: patch.archived,
    }),
  });
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  loading: true,
  dbConnected: false,
  dbError: null,
  saving: false,

  notebooks: [],
  notes: [],
  aiConfig: { ...EMPTY_AI_CONFIG },
  recipes: [],
  activeNoteId: null,
  view: 'all',
  activeTag: null,
  searchQuery: '',
  sortBy: 'updated',
  editorMode: 'write',
  darkMode: false,
  aiMessages: [],
  aiScope: 'note',
  enhanceDraft: null,
  proposals: [],

  hydrate: async () => {
    set({ loading: true, dbError: null });
    try {
      const savedTheme =
        typeof window !== 'undefined' ? window.localStorage.getItem('folio-theme') : null;
      const darkMode = savedTheme === 'dark';

      const res = await fetch('/api/workspace', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data.dbConnected) {
        set({
          loading: false,
          dbConnected: false,
          dbError: data.error || 'Could not connect to PostgreSQL.',
          darkMode,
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
        notebooks: data.notebooks || [],
        notes,
        aiConfig: data.aiConfig || { ...EMPTY_AI_CONFIG },
        recipes: data.recipes || [],
        proposals: data.proposals || [],
        activeNoteId: validActive,
        darkMode,
      });
    } catch (err) {
      set({
        loading: false,
        dbConnected: false,
        dbError: err instanceof Error ? err.message : 'Failed to load workspace.',
      });
    }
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
        headers: { 'Content-Type': 'application/json' },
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
        view: ['tasks', 'graph', 'archive'].includes(s.view) ? 'all' : s.view,
        enhanceDraft: null,
      }));
      return note;
    } catch {
      return null;
    }
  },

  openOrCreateDailyNote: async () => {
    const state = get();
    const todayIso = new Date().toISOString().slice(0, 10);
    const existing = state.notes.find(
      (n) => !n.archived && n.type === 'Daily' && n.properties.date === todayIso
    );
    if (existing) {
      set({ view: 'daily', activeNoteId: existing.id });
      return;
    }
    const label = new Date().toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const created = await get().createNote({
      title: `Daily Note — ${label}`,
      type: 'Daily',
      properties: { date: todayIso },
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
        await patchNoteOnServer(id, current);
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
    await fetch(`/api/notes/${id}`, { method: 'DELETE' }).catch(() => {});
  },

  pushAiMessage: (msg) => set((s) => ({ aiMessages: [...s.aiMessages, msg] })),
  clearAiMessages: () => set({ aiMessages: [] }),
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
        activeNoteId: null,
        view: 'all',
        activeTag: null,
        aiMessages: [],
        enhanceDraft: null,
      });
      return true;
    } catch {
      return false;
    }
  },
}));
