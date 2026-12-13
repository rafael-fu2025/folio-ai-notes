'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  ActionProposal,
  AiChatMessage,
  AiConfig,
  AiRecipe,
  EnhanceBlock,
  Note,
  NoteType,
  TranscriptSegment,
  WorkspaceView,
} from '@/lib/types';
import { createSeedNotes, DEFAULT_AI_CONFIG, DEFAULT_RECIPES, SEED_FOLDERS } from '@/lib/seedData';

interface WorkspaceState {
  notes: Note[];
  folders: string[];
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

  setView: (view: WorkspaceView) => void;
  setActiveNoteId: (id: string | null) => void;
  setActiveTag: (tag: string | null) => void;
  setSearchQuery: (q: string) => void;
  setSortBy: (s: 'updated' | 'created' | 'title') => void;
  setEditorMode: (m: 'write' | 'split' | 'read') => void;
  toggleDarkMode: () => void;
  setAiScope: (scope: 'note' | 'all') => void;
  setAiConfig: (cfg: AiConfig) => void;
  addRecipe: (name: string, prompt: string) => void;
  deleteRecipe: (id: string) => void;
  addFolder: (name: string) => void;

  createNote: (opts?: Partial<Pick<Note, 'title' | 'folder' | 'type' | 'content' | 'tags' | 'properties'>>) => Note;
  openOrCreateDailyNote: () => void;
  updateNote: (id: string, patch: Partial<Note>) => void;
  toggleTaskInNote: (noteId: string, lineIndex: number) => void;
  saveSnapshot: (noteId: string, reason: string) => void;
  restoreSnapshot: (noteId: string, snapshotId: string) => void;
  appendTranscript: (noteId: string, segments: TranscriptSegment[]) => void;
  deleteNote: (id: string) => void;
  duplicateNote: (id: string) => void;

  pushAiMessage: (msg: AiChatMessage) => void;
  setEnhanceDraft: (draft: EnhanceBlock[] | null) => void;
  setProposals: (proposals: ActionProposal[]) => void;
  approveProposal: (id: string) => void;
  dismissProposal: (id: string) => void;
  resetDemo: () => void;
}

const initialNotes = createSeedNotes();

export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      notes: initialNotes,
      folders: [...SEED_FOLDERS],
      aiConfig: { ...DEFAULT_AI_CONFIG },
      recipes: [...DEFAULT_RECIPES],
      activeNoteId: initialNotes[0]?.id ?? null,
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

      setView: (view) => set({ view, activeTag: null }),
      setActiveNoteId: (activeNoteId) => set({ activeNoteId, enhanceDraft: null, proposals: [] }),
      setActiveTag: (activeTag) => set({ activeTag }),
      setSearchQuery: (searchQuery) => set({ searchQuery }),
      setSortBy: (sortBy) => set({ sortBy }),
      setEditorMode: (editorMode) => set({ editorMode }),
      toggleDarkMode: () => set((s) => ({ darkMode: !s.darkMode })),
      setAiScope: (aiScope) => set({ aiScope }),
      setAiConfig: (aiConfig) => set({ aiConfig }),

      addRecipe: (name, prompt) =>
        set((s) => ({ recipes: [...s.recipes, { id: `rec-${Date.now()}`, name, prompt }] })),
      deleteRecipe: (id) =>
        set((s) => ({ recipes: s.recipes.filter((r) => r.id !== id) })),
      addFolder: (name) =>
        set((s) => (s.folders.includes(name) ? s : { folders: [...s.folders, name] })),

      createNote: (opts) => {
        const state = get();
        const folder =
          opts?.folder ??
          (state.view.startsWith('folder:') ? state.view.slice(7) : state.folders[0] ?? 'Product');
        const note: Note = {
          id: `note-${Date.now()}`,
          title: opts?.title ?? '',
          folder,
          type: (opts?.type as NoteType) ?? 'Note',
          properties: opts?.properties ?? {},
          tags: opts?.tags ?? [],
          pinned: state.view === 'pinned',
          archived: false,
          hasTranscript: false,
          transcript: [],
          snapshots: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: opts?.content ?? '',
        };
        set((s) => ({
          notes: [note, ...s.notes],
          activeNoteId: note.id,
          view: ['tasks', 'graph', 'archive'].includes(s.view) ? 'all' : s.view,
          enhanceDraft: null,
        }));
        return note;
      },

      openOrCreateDailyNote: () => {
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
        const created = get().createNote({
          title: `Daily Note — ${label}`,
          type: 'Daily',
          properties: { date: todayIso },
          tags: ['daily'],
          content: `## Focus for Today\n- [ ] Review open tasks across active notes @You due:${todayIso}\n\n## Scratchpad\nJot quick thoughts or [[wiki-links]] here.`,
        });
        set({ view: 'daily', activeNoteId: created.id });
      },

      updateNote: (id, patch) =>
        set((s) => ({
          notes: s.notes.map((n) =>
            n.id === id ? { ...n, ...patch, updatedAt: Date.now() } : n
          ),
        })),

      toggleTaskInNote: (noteId, lineIndex) =>
        set((s) => ({
          notes: s.notes.map((n) => {
            if (n.id !== noteId) return n;
            const lines = n.content.split('\n');
            if (lines[lineIndex] === undefined) return n;
            if (/^\s*[-*]\s+\[ \]/.test(lines[lineIndex])) {
              lines[lineIndex] = lines[lineIndex].replace(/\[ \]/, '[x]');
            } else if (/^\s*[-*]\s+\[[xX]\]/.test(lines[lineIndex])) {
              lines[lineIndex] = lines[lineIndex].replace(/\[[xX]\]/, '[ ]');
            }
            return { ...n, content: lines.join('\n'), updatedAt: Date.now() };
          }),
        })),

      saveSnapshot: (noteId, reason) =>
        set((s) => ({
          notes: s.notes.map((n) => {
            if (n.id !== noteId) return n;
            const next = [
              { id: `snap-${Date.now()}`, reason, savedAt: Date.now(), title: n.title, content: n.content },
              ...(n.snapshots || []),
            ].slice(0, 15);
            return { ...n, snapshots: next };
          }),
        })),

      restoreSnapshot: (noteId, snapshotId) =>
        set((s) => ({
          notes: s.notes.map((n) => {
            if (n.id !== noteId) return n;
            const snap = (n.snapshots || []).find((x) => x.id === snapshotId);
            if (!snap) return n;
            return { ...n, title: snap.title, content: snap.content, updatedAt: Date.now() };
          }),
        })),

      appendTranscript: (noteId, segments) =>
        set((s) => ({
          notes: s.notes.map((n) =>
            n.id === noteId
              ? { ...n, hasTranscript: true, transcript: [...(n.transcript || []), ...segments], updatedAt: Date.now() }
              : n
          ),
        })),

      deleteNote: (id) =>
        set((s) => {
          const remaining = s.notes.filter((n) => n.id !== id);
          return {
            notes: remaining,
            activeNoteId: s.activeNoteId === id ? remaining[0]?.id ?? null : s.activeNoteId,
          };
        }),

      duplicateNote: (id) => {
        const target = get().notes.find((n) => n.id === id);
        if (!target) return;
        const copy: Note = {
          ...target,
          id: `note-${Date.now()}`,
          title: `${target.title || 'Untitled'} (Copy)`,
          tags: [...target.tags],
          properties: { ...target.properties },
          transcript: [...target.transcript],
          snapshots: [],
          pinned: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        set((s) => ({ notes: [copy, ...s.notes], activeNoteId: copy.id }));
      },

      pushAiMessage: (msg) => set((s) => ({ aiMessages: [...s.aiMessages, msg] })),
      setEnhanceDraft: (enhanceDraft) => set({ enhanceDraft }),
      setProposals: (proposals) => set({ proposals }),
      approveProposal: (id) =>
        set((s) => ({
          proposals: s.proposals.map((p) => (p.id === id ? { ...p, status: 'approved' } : p)),
        })),
      dismissProposal: (id) =>
        set((s) => ({ proposals: s.proposals.filter((p) => p.id !== id) })),
      resetDemo: () => {
        const fresh = createSeedNotes();
        set({
          notes: fresh,
          folders: [...SEED_FOLDERS],
          aiConfig: { ...DEFAULT_AI_CONFIG },
          recipes: [...DEFAULT_RECIPES],
          activeNoteId: fresh[0]?.id ?? null,
          view: 'all',
          activeTag: null,
          aiMessages: [],
          enhanceDraft: null,
          proposals: [],
        });
      },
    }),
    {
      name: 'folio-workspace-v1',
      partialize: (s) => ({
        notes: s.notes,
        folders: s.folders,
        aiConfig: s.aiConfig,
        recipes: s.recipes,
        activeNoteId: s.activeNoteId,
        darkMode: s.darkMode,
      }),
    }
  )
);
