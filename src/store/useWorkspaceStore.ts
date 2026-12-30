'use client';

import { create } from 'zustand';
import {
  ActionProposal,
  AiChatMessage,
  AiConfig,
  AiRecipe,
  AiScope,
  AiThreadMeta,
  AiThreadState,
  ApprovalPreview,
  AuthUser,
  CalendarEvent,
  EMPTY_AI_CONFIG,
  EnhanceBlock,
  Note,
  Notebook,
  NoteSnapshot,
  NoteType,
  TranscriptSegment,
  TrashNoteSummary,
  WorkspaceView,
} from '@/lib/types';
import {
  enqueueNotePatch,
  flushOfflineQueue,
  getOfflineQueueCount,
  getQueuedNoteIds,
  rewriteQueuedNoteFolder,
  shouldDropQueuedStatus,
} from '@/lib/offlineQueue';
import { mergeServerNotes as mergeServerNotesPure, resolveActiveNoteId } from '@/lib/workspaceSync';
import { isNoteInStructuralView, resolveViewActiveNoteId } from '@/lib/noteViews';
import { pathnameForView, viewFromPathname } from '@/lib/workspaceRoutes';
import {
  aiThreadKeyForView,
  defaultScopeForThread,
  findThread,
  isThreadStreaming,
  shouldFollowView,
  threadKeyOf,
  WORKSPACE_THREAD_KEY,
  type AiThreadKey,
} from '@/lib/aiThreads';

const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Keep the browser URL slug in sync with the active workspace screen. */
function syncViewUrl(view: WorkspaceView): void {
  if (typeof window === 'undefined') return;
  // Preserve active Study sub-routes (/study/audio, /study/quiz, etc.)
  if (view === 'study' && viewFromPathname(window.location.pathname) === 'study') {
    return;
  }
  const nextPath = pathnameForView(view);
  if (window.location.pathname !== nextPath) {
    try {
      window.history.pushState({ view }, '', nextPath);
    } catch {
      // ignore history failures (e.g. sandboxed iframe)
    }
  }
}
const inFlightSaves = new Set<string>();
const inFlightByNote = new Map<string, Promise<void>>();
let lastWorkspaceEtag: string | null = null;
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

/** A thread's messages before it has been loaded from the server. */
function emptyThreadState(): AiThreadState {
  return { loaded: false, messages: [], summary: '', compactedCount: 0 };
}

/** Chat state shared by every "signed out / cleared" reset. */
const EMPTY_CHAT_STATE = {
  aiThreads: [] as AiThreadMeta[],
  aiThreadsById: {} as Record<string, AiThreadState>,
  aiActiveThreadId: null as string | null,
  aiPinnedThreadId: null as string | null,
};

type ChatSlice = Pick<WorkspaceState, 'aiThreads' | 'aiThreadsById' | 'aiActiveThreadId' | 'aiPinnedThreadId'>;

function withThreadState(
  s: Pick<WorkspaceState, 'aiThreadsById'>,
  threadId: string,
  update: (thread: AiThreadState) => AiThreadState
): Record<string, AiThreadState> {
  return { ...s.aiThreadsById, [threadId]: update(s.aiThreadsById[threadId] ?? emptyThreadState()) };
}

function upsertThreadMeta(threads: AiThreadMeta[], meta: AiThreadMeta): AiThreadMeta[] {
  const idx = threads.findIndex((t) => t.id === meta.id);
  if (idx === -1) return [meta, ...threads];
  const next = [...threads];
  next[idx] = { ...next[idx], ...meta };
  return next;
}

/**
 * Adopt the server's thread list, keeping the messages already loaded for
 * threads that still exist. Messages of threads the server no longer has are
 * dropped along with them.
 */
function reconcileAiThreads(
  state: Pick<WorkspaceState, 'aiThreadsById'>,
  incoming: AiThreadMeta[] | undefined
): Partial<ChatSlice> {
  if (!Array.isArray(incoming)) return {};
  const keep = new Set(incoming.map((t) => t.id));
  const aiThreadsById: Record<string, AiThreadState> = {};
  for (const [id, threadState] of Object.entries(state.aiThreadsById)) {
    if (keep.has(id)) aiThreadsById[id] = threadState;
  }
  return { aiThreads: incoming, aiThreadsById };
}

/** Only the latest ensureAiThread call may apply its result. */
let aiEnsureSeq = 0;

interface ThreadLoadResponse {
  thread: AiThreadMeta;
  messages: AiChatMessage[];
  summary: string;
  compactedCount: number;
}

/** Get-or-create a scope's thread on the server, returning it with its messages. */
async function fetchOrCreateThread(key: AiThreadKey): Promise<ThreadLoadResponse | null> {
  try {
    const res = await fetch('/api/ai/chat/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-folio-client-id': FOLIO_CLIENT_ID },
      body: JSON.stringify({
        kind: key.kind,
        ...(key.notebookId ? { notebookId: key.notebookId } : {}),
      }),
    });
    if (!res.ok) return null;
    return (await res.json()) as ThreadLoadResponse;
  } catch {
    return null;
  }
}

/** A loaded thread's messages merged into the chat state. */
function withLoadedThread(cur: ChatSlice, data: ThreadLoadResponse): ChatSlice {
  return {
    ...cur,
    aiThreads: upsertThreadMeta(cur.aiThreads, data.thread),
    aiThreadsById: {
      ...cur.aiThreadsById,
      [data.thread.id]: {
        loaded: true,
        messages: data.messages,
        summary: data.summary,
        compactedCount: data.compactedCount,
      },
    },
  };
}

/**
 * Re-fetch the active thread's messages after a sync, in case another device
 * cleared or extended it. Skipped while it is streaming or already current.
 */
async function reloadActiveAiThreadIfIdle(): Promise<void> {
  const s = useWorkspaceStore.getState();
  const id = s.aiActiveThreadId;
  if (!id) return;
  const threadState = s.aiThreadsById[id];
  const meta = s.aiThreads.find((t) => t.id === id);
  if (!threadState?.loaded || !meta) return;
  if (isThreadStreaming(threadState.messages)) return;
  if (meta.messageCount === threadState.messages.length) return;
  try {
    const res = await fetch(`/api/ai/chat/threads/${id}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as ThreadLoadResponse;
    const now = useWorkspaceStore.getState();
    if (now.aiActiveThreadId !== id || isThreadStreaming(now.aiThreadsById[id]?.messages ?? [])) return;
    useWorkspaceStore.setState({
      aiThreadsById: {
        ...now.aiThreadsById,
        [id]: { loaded: true, messages: data.messages, summary: data.summary, compactedCount: data.compactedCount },
      },
    });
  } catch {
    // ignore transient background errors
  }
}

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

export interface WorkspaceState {
  loading: boolean;
  authRequired: boolean;
  dbConnected: boolean;
  realtimeEnabled: boolean;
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
  darkMode: boolean;
  /** The user's chat threads (metadata), most recently active first. */
  aiThreads: AiThreadMeta[];
  /** Loaded messages + compaction state per thread id (loaded on demand). */
  aiThreadsById: Record<string, AiThreadState>;
  aiActiveThreadId: string | null;
  /**
   * Thread chosen by hand from the assistant header. It stays until a different
   * notebook is opened; null means "follow the notebook of the current view".
   */
  aiPinnedThreadId: string | null;
  aiScope: AiScope;
  enhanceDraft: EnhanceBlock[] | null;
  proposals: ActionProposal[];
  /** Deleted notes waiting in Trash (30-day retention). */
  trashNotes: TrashNoteSummary[];

  hydrate: (opts?: { silent?: boolean }) => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  syncFromServer: () => Promise<void>;
  /** Refresh only the calendar events list (targeted SSE reconciliation). */
  refreshCalendarEvents: () => Promise<void>;
  /** Refresh only the notebook list (targeted SSE reconciliation). */
  refreshNotebooks: () => Promise<void>;
  /** Refresh only the recipes list (targeted SSE reconciliation). */
  refreshRecipes: () => Promise<void>;
  /** Refresh only the action proposals list (targeted SSE reconciliation). */
  refreshProposals: () => Promise<void>;
  setOfflineStatus: (offline: boolean) => void;
  syncOfflineQueue: () => Promise<number>;

  setView: (view: WorkspaceView, opts?: { syncUrl?: boolean }) => void;
  setActiveNoteId: (id: string | null) => void;
  setActiveTag: (tag: string | null) => void;
  setSearchQuery: (q: string) => void;
  setSortBy: (s: 'updated' | 'created' | 'title') => void;
  toggleDarkMode: () => void;
  setAiScope: (scope: AiScope) => void;

  addRecipe: (name: string, prompt: string) => Promise<boolean>;
  deleteRecipe: (id: string) => Promise<void>;
  addNotebook: (
    name: string,
    opts?: { switchToView?: boolean; moveNoteId?: string }
  ) => Promise<{ ok: boolean; notebook?: Notebook; error?: string }>;
  renameNotebook: (id: string, name: string) => Promise<{ ok: boolean; error?: string }>;
  deleteNotebook: (id: string) => Promise<{ ok: boolean; error?: string }>;
  undoDeleteNotebook: (id: string) => boolean;

  createNote: (
    opts?: Partial<Pick<Note, 'title' | 'folder' | 'type' | 'content' | 'tags' | 'properties'>>
  ) => Promise<Note | null>;
  openOrCreateDailyNote: (dateIso?: string) => Promise<void>;
  updateNote: (id: string, patch: Partial<Note>, immediate?: boolean) => void;
  /** Update note content locally in memory (e.g. mid-stream live notes) without firing a PATCH yet. */
  setNoteContentLocal: (id: string, content: string) => void;
  toggleTaskInNote: (noteId: string, lineIndex: number) => void;
  saveSnapshot: (
    noteId: string,
    reason: string,
    snapshot?: { title?: string; content?: string }
  ) => Promise<boolean>;
  /** Fetch full snapshot bodies for a note (workspace payload only has summaries). */
  loadNoteSnapshots: (noteId: string) => Promise<boolean>;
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
  /** Restore a note from Trash back into the workspace. */
  restoreTrashNote: (trashId: string) => Promise<{ ok: boolean; note?: Note; error?: string }>;
  /** Permanently delete one Trashed note. */
  deleteTrashNote: (trashId: string) => Promise<boolean>;
  /** Permanently delete every Trashed note. */
  emptyTrash: () => Promise<boolean>;
  /** Refresh only the Trash list (targeted SSE reconciliation). */
  refreshTrash: () => Promise<void>;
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

  authRegister: (
    name: string,
    email: string,
    password: string,
    turnstileToken?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  authLogin: (
    email: string,
    password: string,
    totpCode?: string,
    turnstileToken?: string
  ) => Promise<{ ok: boolean; mfaRequired?: boolean; error?: string }>;
  authCompleteOAuthMfa: (totpCode: string) => Promise<{ ok: boolean; error?: string }>;
  authForgotPassword: (
    email: string,
    turnstileToken?: string
  ) => Promise<{ ok: boolean; message?: string; error?: string }>;
  authLogout: () => Promise<void>;

  /**
   * Resolve the thread the assistant should show (pinned thread, else the
   * current view's notebook, else the last one), creating it on first use and
   * loading its messages. Call after hydrate and whenever the view changes.
   */
  ensureAiThread: () => Promise<void>;
  /** Choose a thread by hand from the header; `null` returns to following the view. */
  pinAiThread: (threadId: string | null) => Promise<void>;
  /** Same, for a scope whose thread may not exist yet (creates it). */
  pinAiThreadByKey: (key: AiThreadKey) => Promise<void>;
  /** Reload the thread list from the server. */
  refreshAiThreads: () => Promise<void>;

  pushAiMessage: (threadId: string, msg: AiChatMessage) => void;
  updateLastAiMessage: (threadId: string, updater: (prev: AiChatMessage) => AiChatMessage) => void;
  updateAiMessage: (
    threadId: string,
    index: number,
    updater: (prev: AiChatMessage) => AiChatMessage
  ) => void;
  decideAgentToolApproval: (
    threadId: string,
    messageIndex: number,
    toolCallId: string,
    approvalId: string,
    decision: 'approve' | 'reject'
  ) => Promise<{ ok: boolean; output?: string; error?: boolean; message?: string }>;
  setAiThreadCompactedCount: (threadId: string, count: number) => void;
  /** Clear one thread's messages, or every thread's when no id is given. */
  clearAiMessages: (threadId?: string) => Promise<void>;
  /** Delete a thread for good (previous chats of deleted notebooks). */
  deleteAiThread: (threadId: string) => Promise<void>;
  setEnhanceDraft: (draft: EnhanceBlock[] | null) => void;
  addProposals: (proposals: ActionProposal[]) => void;
  approveProposal: (id: string) => Promise<void>;
  dismissProposal: (id: string) => Promise<void>;
  clearWorkspace: () => Promise<boolean>;
}

const pendingResave = new Set<string>();
const streamingLocalNotes = new Set<string>();

function savingActive(): boolean {
  return pendingTimers.size > 0 || inFlightSaves.size > 0 || pendingResave.size > 0;
}

function hasPendingLocalChanges(noteId: string, queuedIds: Set<string>): boolean {
  return (
    pendingTimers.has(noteId) ||
    inFlightSaves.has(noteId) ||
    pendingResave.has(noteId) ||
    streamingLocalNotes.has(noteId) ||
    queuedIds.has(noteId)
  );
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
 * Notes created moments ago on this client. A workspace sync that started
 * before the create committed can return a snapshot without them; keeping the
 * local copy for a short window prevents that stale response from dropping a
 * just-created note. Cleared once the server snapshot includes the note.
 */
const recentlyCreatedNotes = new Map<string, number>();
const RECENTLY_CREATED_WINDOW_MS = 10_000;

function markRecentlyCreated(noteId: string): void {
  const now = Date.now();
  recentlyCreatedNotes.set(noteId, now);
  recentlyCreatedNotes.forEach((at, id) => {
    if (now - at > RECENTLY_CREATED_WINDOW_MS) recentlyCreatedNotes.delete(id);
  });
}

function clearRecentlyCreated(noteId: string): void {
  recentlyCreatedNotes.delete(noteId);
}

/**
 * Merge server notes with local state, preserving local copies that still have
 * unsaved/pending mutations and excluding notes/notebooks with deferred deletes.
 */
function mergeServerNotes(serverNotes: Note[], localNotes: Note[]): Note[] {
  const queued = new Set(getQueuedNoteIds());
  const now = Date.now();
  const serverIds = new Set(serverNotes.map((n) => n.id));
  const preserveLocalIds = new Set<string>();
  recentlyCreatedNotes.forEach((at, id) => {
    if (now - at > RECENTLY_CREATED_WINDOW_MS) {
      recentlyCreatedNotes.delete(id);
      return;
    }
    if (serverIds.has(id)) {
      recentlyCreatedNotes.delete(id);
      return;
    }
    preserveLocalIds.add(id);
  });
  return mergeServerNotesPure({
    serverNotes,
    localNotes,
    pendingDeletes: {
      noteIds: new Set(pendingNoteDeletes.keys()),
      notebookIds: new Set(pendingNotebookDeletes.keys()),
    },
    queuedIds: queued,
    hasPendingTimer: (id) =>
      pendingTimers.has(id) || pendingResave.has(id) || streamingLocalNotes.has(id),
    hasInFlightSave: (id) => inFlightSaves.has(id),
    preserveLocalIds,
  });
}

/** Remembers the last open note per view so switching back restores it. */
const lastActiveNoteByView: Record<string, string> = {};

function rememberActiveNoteForView(s: Pick<WorkspaceState, 'view' | 'activeNoteId' | 'notes' | 'notebooks'>): void {
  if (!s.activeNoteId) return;
  const note = s.notes.find((n) => n.id === s.activeNoteId);
  if (note && isNoteInStructuralView(note, s.view, { notebooks: s.notebooks })) {
    lastActiveNoteByView[s.view] = s.activeNoteId;
  }
}

function shouldNeverQueueForRetry(status: number): boolean {
  // Permanent validation/missing errors and tier/permission 403s would otherwise
  // loop in offlineQueue forever.
  return shouldDropQueuedStatus(status) || status === 403;
}

interface PatchNoteResult {
  ok: boolean;
  status: number;
  notebookId?: string | null;
  folder?: string;
}

async function patchNoteOnServer(id: string, patch: Partial<Note>): Promise<PatchNoteResult> {
  const res = await fetch(`/api/notes/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-folio-client-id': FOLIO_CLIENT_ID },
    body: JSON.stringify(notePatchPayload(patch)),
  });
  if (!res.ok) {
    return { ok: false, status: res.status };
  }
  try {
    const data = (await res.json()) as { notebookId?: string | null; folder?: string };
    return { ok: true, status: res.status, notebookId: data.notebookId, folder: data.folder };
  } catch {
    return { ok: true, status: res.status };
  }
}

function applyServerNotePlacement(note: Note, result: PatchNoteResult): Note {
  if (!result.ok) return note;
  const nextNotebookId =
    result.notebookId !== undefined ? result.notebookId : note.notebookId;
  const nextFolder = result.folder !== undefined ? result.folder : note.folder;
  if (nextNotebookId === note.notebookId && nextFolder === note.folder) return note;
  return { ...note, notebookId: nextNotebookId, folder: nextFolder };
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
  realtimeEnabled: false,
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
  darkMode: false,
  aiThreads: [],
  aiThreadsById: {},
  aiActiveThreadId: null,
  aiPinnedThreadId: null,
  aiScope: 'note',
  enhanceDraft: null,
  proposals: [],
  trashNotes: [],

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
      const etag = res.headers.get('etag');
      if (etag) lastWorkspaceEtag = etag;
      let data: Record<string, unknown> = {};
      try {
        data = (await res.json()) as Record<string, unknown>;
      } catch {
        data = {};
      }

      if (res.status === 401) {
        lastWorkspaceEtag = null;
        set({
          loading: false,
          authRequired: true,
          dbConnected: true,
          realtimeEnabled: false,
          dbError: null,
          darkMode,
          user: null,
          notebooks: [],
          notes: [],
          aiConfig: { ...EMPTY_AI_CONFIG },
          transcription: { ...EMPTY_TRANSCRIPTION },
          recipes: [],
          proposals: [],
          trashNotes: [],
          calendarEvents: [],
          activeNoteId: null,
          ...EMPTY_CHAT_STATE,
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
      const validActive = resolveActiveNoteId(currentActive, notes, {
        view: state.view,
        notebooks,
        rememberedByView: lastActiveNoteByView,
        sortBy: state.sortBy,
      });

      const serverThreads = Array.isArray(data.aiThreads)
        ? (data.aiThreads as AiThreadMeta[])
        : undefined;

      set({
        loading: false,
        authRequired: false,
        dbConnected: true,
        realtimeEnabled: Boolean(data.realtimeEnabled),
        dbError: null,
        user: (data.user as AuthUser | null) || null,
        notebooks,
        notes,
        aiConfig: (data.aiConfig as AiConfig) || { ...EMPTY_AI_CONFIG },
        transcription: normalizeTranscriptionInfo(data.transcription),
        recipes: Array.isArray(data.recipes) ? (data.recipes as AiRecipe[]) : [],
        proposals,
        trashNotes: Array.isArray(data.trash) ? (data.trash as TrashNoteSummary[]) : [],
        calendarEvents: Array.isArray(data.calendarEvents)
          ? (data.calendarEvents as CalendarEvent[])
          : [],
        ...reconcileAiThreads(state, serverThreads),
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
      const headers: HeadersInit = lastWorkspaceEtag
        ? { 'If-None-Match': lastWorkspaceEtag }
        : {};
      const res = await fetch('/api/workspace', { cache: 'no-store', headers });
      if (res.status === 304) {
        return;
      }
      if (res.status === 401) {
        lastWorkspaceEtag = null;
        set({
          loading: false,
          authRequired: true,
          dbConnected: true,
          realtimeEnabled: false,
          dbError: null,
          user: null,
          notebooks: [],
          notes: [],
          aiConfig: { ...EMPTY_AI_CONFIG },
          transcription: { ...EMPTY_TRANSCRIPTION },
          recipes: [],
          proposals: [],
          trashNotes: [],
          calendarEvents: [],
          activeNoteId: null,
          ...EMPTY_CHAT_STATE,
          enhanceDraft: null,
        });
        return;
      }
      if (!res.ok) return;
      const etag = res.headers.get('etag');
      if (etag) lastWorkspaceEtag = etag;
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

        const validActive = resolveActiveNoteId(state.activeNoteId, mergedNotes, {
          view: state.view,
          notebooks,
          rememberedByView: lastActiveNoteByView,
          sortBy: state.sortBy,
        });

        const serverThreads = Array.isArray(data.aiThreads)
          ? (data.aiThreads as AiThreadMeta[])
          : undefined;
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
          trashNotes: Array.isArray(data.trash) ? (data.trash as TrashNoteSummary[]) : state.trashNotes,
          calendarEvents: Array.isArray(data.calendarEvents)
            ? (data.calendarEvents as CalendarEvent[])
            : [],
          ...reconcileAiThreads(state, serverThreads),
          activeNoteId: validActive,
        };
      });

      // Another device may have cleared or extended this thread; refresh it if idle.
      await reloadActiveAiThreadIfIdle();
    } catch {
      // ignore transient background sync errors
    }
  },

  setOfflineStatus: (isOffline) => set({ isOffline }),

  refreshCalendarEvents: async () => {
    try {
      const res = await fetch('/api/calendar', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { events?: CalendarEvent[] };
      if (Array.isArray(data.events)) {
        set({ calendarEvents: data.events });
      }
    } catch {
      // transient; next full sync will reconcile
    }
  },

  refreshNotebooks: async () => {
    try {
      const res = await fetch('/api/notebooks', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { notebooks?: Notebook[] };
      if (Array.isArray(data.notebooks)) {
        set((s) => ({
          notebooks: data.notebooks!.filter((nb) => !pendingNotebookDeletes.has(nb.id)),
        }));
        // Reconcile view if the notebook we're viewing was deleted/renamed on
        // another device (never touching any note content).
        set((s) => {
          if (!s.view.startsWith('folder:')) return {};
          const name = s.view.slice(7);
          const exists = s.notebooks.some((nb) => nb.name === name && !pendingNotebookDeletes.has(nb.id));
          if (exists) return {};
          return {
            view: 'all',
            activeNoteId: resolveViewActiveNoteId({
              view: 'all',
              currentActiveId: s.activeNoteId,
              rememberedByView: lastActiveNoteByView,
              notes: s.notes,
              notebooks: s.notebooks,
              sortBy: s.sortBy,
            }),
          };
        });
      }
    } catch {
      // transient; next full sync will reconcile
    }
  },

  refreshRecipes: async () => {
    try {
      const res = await fetch('/api/recipes', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { recipes?: AiRecipe[] };
      if (Array.isArray(data.recipes)) {
        set({ recipes: data.recipes });
      }
    } catch {
      // transient; next full sync will reconcile
    }
  },

  refreshProposals: async () => {
    try {
      const res = await fetch('/api/ai/proposals', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { proposals?: ActionProposal[] };
      if (Array.isArray(data.proposals)) {
        set((s) => ({
          proposals: data.proposals!.filter((p) => !pendingNoteDeletes.has(p.noteId)),
        }));
      }
    } catch {
      // transient; next full sync will reconcile
    }
  },

  refreshTrash: async () => {
    try {
      const res = await fetch('/api/trash', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { trash?: TrashNoteSummary[] };
      if (Array.isArray(data.trash)) {
        set({ trashNotes: data.trash });
      }
    } catch {
      // transient; next full sync will reconcile
    }
  },

  syncOfflineQueue: async () => {
    const result = await flushOfflineQueue(FOLIO_CLIENT_ID);
    set({ offlineQueueCount: result.remaining });
    if (result.flushed > 0) {
      await get().syncFromServer().catch(() => {});
    }
    return result.flushed;
  },

  setView: (view, opts) =>
    set((s) => {
      // Opening Trash always shows the server's current list (a note may have
      // been deleted from another tab, the assistant, or a deferred delete).
      if (view === 'trash') void get().refreshTrash();
      rememberActiveNoteForView(s);
      const activeNoteId = resolveViewActiveNoteId({
        view,
        currentActiveId: s.activeNoteId,
        rememberedByView: lastActiveNoteByView,
        notes: s.notes,
        notebooks: s.notebooks,
        sortBy: s.sortBy,
      });
      if (activeNoteId) lastActiveNoteByView[view] = activeNoteId;
      if (opts?.syncUrl !== false) syncViewUrl(view);
      // Opening a (different) notebook switches the assistant to that
      // notebook's chat and drops a hand-picked thread; other views leave it.
      if (!shouldFollowView(s.view, view, s.notebooks)) return { view, activeTag: null, activeNoteId };
      const followed = findThread(s.aiThreads, aiThreadKeyForView(view, s.notebooks) ?? WORKSPACE_THREAD_KEY);
      return {
        view,
        activeTag: null,
        activeNoteId,
        aiPinnedThreadId: null,
        // Unknown until ensureAiThread() creates it; keep the current one until then.
        ...(followed
          ? { aiActiveThreadId: followed.id, aiScope: defaultScopeForThread(followed.kind) }
          : {}),
      };
    }),
  setActiveNoteId: (activeNoteId) =>
    set((s) => {
      if (activeNoteId) lastActiveNoteByView[s.view] = activeNoteId;
      return { activeNoteId, enhanceDraft: null };
    }),
  setActiveTag: (activeTag) => set({ activeTag }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSortBy: (sortBy) => set({ sortBy }),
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

  addNotebook: async (name, opts) => {
    const clean = name.trim();
    if (!clean) return { ok: false, error: 'Notebook name is required.' };
    try {
      const res = await fetch('/api/notebooks', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-folio-client-id': FOLIO_CLIENT_ID,
        },
        body: JSON.stringify({ name: clean }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        return { ok: false, error: data.error || `Could not create notebook (HTTP ${res.status}).` };
      }
      const nb = (await res.json()) as Notebook;
      set((s) => {
        const existingIdx = s.notebooks.findIndex(
          (x) => x.id === nb.id || x.name.toLowerCase() === nb.name.toLowerCase()
        );
        if (existingIdx >= 0) {
          const notebooks = [...s.notebooks];
          notebooks[existingIdx] = nb;
          return { notebooks };
        }
        return { notebooks: [...s.notebooks, nb] };
      });

      const moveNoteId = opts?.moveNoteId;
      if (moveNoteId) {
        const target = get().notes.find((n) => n.id === moveNoteId);
        if (target && (target.notebookId !== nb.id || target.folder !== nb.name)) {
          get().updateNote(moveNoteId, { folder: nb.name }, true);
        }
      }

      if (opts?.switchToView !== false) {
        get().setView(`folder:${nb.name}`);
        if (moveNoteId) {
          set({ activeNoteId: moveNoteId });
          lastActiveNoteByView[`folder:${nb.name}`] = moveNoteId;
        }
      }
      return { ok: true, notebook: nb };
    } catch {
      return { ok: false, error: 'Network error while creating notebook.' };
    }
  },

  renameNotebook: async (id, name) => {
    const clean = name.trim();
    if (!clean) return { ok: false, error: 'Notebook name is required.' };
    try {
      const res = await fetch(`/api/notebooks/${id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-folio-client-id': FOLIO_CLIENT_ID,
        },
        body: JSON.stringify({ name: clean }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        id?: string;
        name?: string;
        createdAt?: number;
        error?: string;
      };
      if (!res.ok || !data.id || !data.name) {
        return { ok: false, error: data.error || 'Could not rename notebook.' };
      }
      const updated: Notebook = {
        id: data.id,
        name: data.name,
        createdAt: data.createdAt ?? get().notebooks.find((n) => n.id === id)?.createdAt ?? Date.now(),
      };
      const oldName = get().notebooks.find((n) => n.id === id)?.name;
      if (!oldName) return { ok: false, error: 'Notebook not found locally.' };

      set((s) => {
        const nextView =
          s.view === `folder:${oldName}` ? (`folder:${updated.name}` as WorkspaceView) : s.view;
        if (nextView !== s.view && lastActiveNoteByView[s.view]) {
          lastActiveNoteByView[nextView] = lastActiveNoteByView[s.view];
          delete lastActiveNoteByView[s.view];
        }
        return {
          notebooks: s.notebooks.map((nb) => (nb.id === id ? updated : nb)),
          notes: s.notes.map((n) =>
            n.notebookId === id || (!n.notebookId && n.folder === oldName)
              ? { ...n, notebookId: id, folder: updated.name }
              : n
          ),
          view: nextView,
        };
      });

      // Keep offline queued edits pointed at the renamed notebook (content intact).
      rewriteQueuedNoteFolder(oldName, updated.name);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error while renaming notebook.' };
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
      return { ok: true };
    }

    const notebook = state.notebooks[notebookIndex];
    const affectedNotes = state.notes
      .filter((n) => n.notebookId === id || n.folder === notebook.name)
      .map((n) => ({ id: n.id, notebookId: n.notebookId, folder: n.folder }));
    const affectedIds = new Set(affectedNotes.map((a) => a.id));
    const previousView = state.view;

    // Rewrite queued offline patches so they move notes to Unfiled instead of
    // recreating the deleted notebook when flushed later (content untouched).
    rewriteQueuedNoteFolder(notebook.name, 'Unfiled', {
      noteIds: affectedIds,
      notebookId: null,
    });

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
        // Wait for any pre-detach in-flight saves on affected notes first, so a
        // stale PATCH carrying the old notebook name cannot race the DELETE.
        const inFlightForAffected = affectedNotes
          .map((a) => inFlightByNote.get(a.id))
          .filter((p): p is Promise<void> => Boolean(p));
        void Promise.all(inFlightForAffected.map((p) => p.catch(() => undefined)))
          .then(() =>
            fetch(`/api/notebooks/${id}`, {
              method: 'DELETE',
              headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
            })
          )
          .then((res) => {
            if (!res.ok && res.status !== 404) {
              throw new Error(`HTTP ${res.status}`);
            }
            // The notebook's chat survives as a "previous chat" on the server.
            void get().refreshAiThreads();
          })
          .catch((err) => {
            console.warn(`[folio] Failed to delete notebook ${id}`, err);
            const current = pendingNotebookDeletes.get(id);
            if (current && current.fired) pendingNotebookDeletes.delete(id);
            // Roll back optimistic detach so notes are never left detached
            // from a notebook that still exists on the server.
            set((s) => {
              const rollbackNotebook = !s.notebooks.some((nb) => nb.id === id)
                ? (() => {
                    const notebooks = [...s.notebooks];
                    const idx = Math.max(0, Math.min(notebookIndex, notebooks.length));
                    notebooks.splice(idx, 0, notebook);
                    return notebooks;
                  })()
                : s.notebooks;
              const originalById = new Map(affectedNotes.map((a) => [a.id, a]));
              const notes = s.notes.map((n) => {
                const orig = originalById.get(n.id);
                if (!orig || n.notebookId !== null || n.folder !== 'Unfiled') return n;
                return { ...n, notebookId: orig.notebookId, folder: orig.folder };
              });
              return { notebooks: rollbackNotebook, notes };
            });
            rewriteQueuedNoteFolder('Unfiled', notebook.name, { noteIds: affectedIds });
          })
          .finally(() => {
            const current = pendingNotebookDeletes.get(id);
            if (current && current.fired) pendingNotebookDeletes.delete(id);
          });
      }, DEFERRED_DELETE_MS),
    };
    pendingNotebookDeletes.set(id, entry);

    set((s) => {
      const nextView = s.view === `folder:${notebook.name}` ? ('all' as WorkspaceView) : s.view;
      const nextNotes = s.notes.map((n) =>
        n.notebookId === id || n.folder === notebook.name
          ? { ...n, notebookId: null, folder: 'Unfiled' }
          : n
      );
      return {
        notebooks: s.notebooks.filter((n) => n.id !== id),
        notes: nextNotes,
        view: nextView,
        activeNoteId: resolveViewActiveNoteId({
          view: nextView,
          currentActiveId: s.activeNoteId,
          rememberedByView: lastActiveNoteByView,
          notes: nextNotes,
          notebooks: s.notebooks.filter((nb) => nb.id !== id),
          sortBy: s.sortBy,
        }),
        saving: savingActive(),
      };
    });
    return { ok: true };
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
      const nextView = shouldRestoreView ? pending.previousView : s.view;
      return {
        notebooks,
        notes,
        view: nextView,
        activeNoteId: resolveViewActiveNoteId({
          view: nextView,
          currentActiveId: s.activeNoteId,
          rememberedByView: lastActiveNoteByView,
          notes,
          notebooks,
          sortBy: s.sortBy,
        }),
      };
    });
    const affectedIds = new Set(pending.affectedNotes.map((a) => a.id));
    rewriteQueuedNoteFolder('Unfiled', pending.notebook.name, { noteIds: affectedIds });
    return true;
  },

  createNote: async (opts) => {
    const state = get();
    const folder =
      opts?.folder ??
      (state.view.startsWith('folder:') ? state.view.slice(7) : 'Unfiled');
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
      markRecentlyCreated(note.id);
      set((s) => {
        let nextView: WorkspaceView = s.view;
        if (opts?.folder) {
          const targetView: WorkspaceView =
            opts.folder === 'Unfiled' ? 'unfiled' : (`folder:${opts.folder}` as WorkspaceView);
          // Follow explicit folder only when already browsing a folder-like view.
          if (s.view.startsWith('folder:') || s.view === 'unfiled' || s.view === 'all') {
            nextView = s.view === 'all' && opts.folder === 'Unfiled' ? 'all' : targetView;
          }
        } else if (
          ['tasks', 'graph', 'archive', 'trash', 'calendar', 'database', 'whiteboard', 'study'].includes(s.view)
        ) {
          nextView = 'all';
        }
        const nextNotebooks =
          note.notebookId && !s.notebooks.some((nb) => nb.id === note.notebookId)
            ? [...s.notebooks, { id: note.notebookId, name: note.folder, createdAt: Date.now() }]
            : s.notebooks;
        lastActiveNoteByView[nextView] = note.id;
        return {
          notes: [note, ...s.notes],
          activeNoteId: note.id,
          view: nextView,
          notebooks: nextNotebooks,
          enhanceDraft: null,
        };
      });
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
      syncViewUrl('daily');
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
      syncViewUrl('daily');
    }
  },

  setNoteContentLocal: (id, content) => {
    streamingLocalNotes.add(id);
    set((s) => ({
      notes: s.notes.map((n) => (n.id === id ? { ...n, content, updatedAt: Date.now() } : n)),
    }));
  },

  updateNote: (id, patch, immediate = false) => {
    streamingLocalNotes.delete(id);
    const hasContentChange = ['title', 'folder', 'type', 'content', 'tags', 'properties'].some(
      (key) => key in patch
    );
    set((s) => {
      let resolvedNotebookId: string | null | undefined;
      if (patch.folder !== undefined) {
        resolvedNotebookId =
          patch.folder === 'Unfiled'
            ? null
            : s.notebooks.find((nb) => nb.name === patch.folder)?.id ?? undefined;
      }
      return {
        notes: s.notes.map((n) =>
          n.id === id
            ? {
                ...n,
                ...patch,
                ...(resolvedNotebookId !== undefined ? { notebookId: resolvedNotebookId } : {}),
                updatedAt: hasContentChange ? Date.now() : n.updatedAt,
              }
            : n
        ),
        saving: true,
      };
    });

    const existingTimer = pendingTimers.get(id);
    if (existingTimer) clearTimeout(existingTimer);

    const runSave = async () => {
      pendingTimers.delete(id);
      // Coalesce overlapping saves: if a PATCH is already in-flight for this note,
      // mark it for one trailing save of the latest state instead of stacking stale PATCHes.
      if (inFlightSaves.has(id)) {
        pendingResave.add(id);
        set({ saving: true });
        return;
      }
      const current = get().notes.find((n) => n.id === id);
      if (!current) {
        pendingResave.delete(id);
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
          const result = await patchNoteOnServer(id, current);
          if (result.ok) {
            // Sync canonical notebookId/folder from server (e.g. case-insensitive
            // notebook match or implicit creation), without clobbering any
            // newer local edits made while the PATCH was in flight.
            set((s) => ({
              notes: s.notes.map((n) => {
                if (n.id !== id) return n;
                if (
                  n.folder !== current.folder ||
                  n.content !== current.content ||
                  n.title !== current.title
                ) {
                  return n;
                }
                return applyServerNotePlacement(n, result);
              }),
            }));
          } else if (shouldNeverQueueForRetry(result.status)) {
            console.warn(`[folio] Note ${id} update rejected by server (HTTP ${result.status}); not queued.`);
          } else {
            const count = enqueueNotePatch(id, current);
            set({ offlineQueueCount: count });
          }
        } catch {
          const count = enqueueNotePatch(id, current);
          set({ isOffline: true, offlineQueueCount: count });
        }
      });

      if (pendingResave.delete(id)) {
        void runSave();
      }
    };

    if (immediate) {
      void runSave();
    } else {
      const contentLen = get().notes.find((n) => n.id === id)?.content.length ?? 0;
      const debounceMs = contentLen > 20_000 ? 950 : 500;
      pendingTimers.set(id, setTimeout(runSave, debounceMs));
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
      const snap = (await res.json()) as NoteSnapshot;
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

  loadNoteSnapshots: async (noteId) => {
    try {
      const res = await fetch(`/api/notes/${noteId}/snapshots`, { cache: 'no-store' });
      if (!res.ok) return false;
      const data = (await res.json()) as { snapshots?: NoteSnapshot[] };
      if (!Array.isArray(data.snapshots)) return false;
      set((s) => ({
        notes: s.notes.map((n) =>
          n.id === noteId
            ? { ...n, snapshots: data.snapshots as NoteSnapshot[], snapshotsLoaded: true }
            : n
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
      ? resolveViewActiveNoteId({
          view: state.view,
          currentActiveId: null,
          rememberedByView: lastActiveNoteByView,
          notes: remaining,
          notebooks: state.notebooks,
          sortBy: state.sortBy,
        })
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
            if (res.ok) {
              // Keep the Trash list in step without waiting for the next sync.
              void res
                .json()
                .then((data: { trash?: TrashNoteSummary }) => {
                  const summary = data?.trash;
                  if (!summary || !summary.id) return;
                  set((s) => ({
                    trashNotes: s.trashNotes.some((t) => t.id === summary.id)
                      ? s.trashNotes
                      : [summary, ...s.trashNotes],
                  }));
                })
                .catch(() => {});
            } else if (res.status !== 404) {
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
                      ? resolveViewActiveNoteId({
                          view: s.view,
                          currentActiveId: null,
                          rememberedByView: lastActiveNoteByView,
                          notes,
                          notebooks: s.notebooks,
                          sortBy: s.sortBy,
                        })
                      : s.activeNoteId,
                };
              });
            }
          });
      }, DEFERRED_DELETE_MS),
    };
    pendingNoteDeletes.set(id, entry);
    clearRecentlyCreated(id);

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

  restoreTrashNote: async (trashId) => {
    try {
      const res = await fetch(`/api/trash/${trashId}/restore`, {
        method: 'POST',
        headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        note?: Note;
        error?: string;
        message?: string;
      };
      if (!res.ok || !data.note) {
        return { ok: false, error: data.error || data.message || 'Could not restore the note.' };
      }
      const note = data.note;
      markRecentlyCreated(note.id);
      set((s) => {
        const exists = s.notes.some((n) => n.id === note.id);
        const notes = exists
          ? s.notes.map((n) => (n.id === note.id ? note : n))
          : [note, ...s.notes];
        const notebooks =
          note.notebookId && !s.notebooks.some((nb) => nb.id === note.notebookId)
            ? [...s.notebooks, { id: note.notebookId, name: note.folder, createdAt: Date.now() }]
            : s.notebooks;
        const nextView: WorkspaceView = s.view === 'trash' ? 'all' : s.view;
        lastActiveNoteByView[nextView] = note.id;
        return {
          notes,
          notebooks,
          trashNotes: s.trashNotes.filter((t) => t.id !== trashId),
          view: nextView,
          activeNoteId: note.id,
          enhanceDraft: null,
        };
      });
      return { ok: true, note };
    } catch {
      return { ok: false, error: 'Network error while restoring the note.' };
    }
  },

  deleteTrashNote: async (trashId) => {
    try {
      const res = await fetch(`/api/trash/${trashId}`, {
        method: 'DELETE',
        headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
      });
      if (!res.ok && res.status !== 404) return false;
      set((s) => ({ trashNotes: s.trashNotes.filter((t) => t.id !== trashId) }));
      return true;
    } catch {
      return false;
    }
  },

  emptyTrash: async () => {
    try {
      const res = await fetch('/api/trash', {
        method: 'DELETE',
        headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
      });
      if (!res.ok) return false;
      set({ trashNotes: [] });
      return true;
    } catch {
      return false;
    }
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
      // Never auto-switch the active note to an unrelated incoming note when
      // the current selection belongs to the current view.
      const activeNoteId = resolveViewActiveNoteId({
        view: s.view,
        currentActiveId: s.activeNoteId,
        rememberedByView: lastActiveNoteByView,
        notes,
        notebooks: s.notebooks,
        sortBy: s.sortBy,
      });
      return { notes, activeNoteId };
    });
  },

  removeNoteFromServer: (id) => {
    if (pendingNoteDeletes.has(id)) return;
    clearRecentlyCreated(id);
    const queued = new Set(getQueuedNoteIds());
    if (hasPendingLocalChanges(id, queued)) return;
    set((s) => {
      if (!s.notes.some((n) => n.id === id)) return {};
      const remaining = s.notes.filter((n) => n.id !== id);
      return {
        notes: remaining,
        proposals: s.proposals.filter((p) => p.noteId !== id),
        activeNoteId:
          s.activeNoteId === id
            ? resolveViewActiveNoteId({
                view: s.view,
                currentActiveId: null,
                rememberedByView: lastActiveNoteByView,
                notes: remaining,
                notebooks: s.notebooks,
                sortBy: s.sortBy,
              })
            : s.activeNoteId,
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
      syncViewUrl('all');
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

  authRegister: async (name, email, password, turnstileToken) => {
    try {
      const payload: Record<string, string> = { name, email, password };
      if (turnstileToken && turnstileToken.trim()) payload.turnstileToken = turnstileToken.trim();
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: data.error || 'Registration failed.' };
      set({ activeNoteId: null, ...EMPTY_CHAT_STATE });
      await get().hydrate({ silent: true });
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error during registration.' };
    }
  },

  authLogin: async (email, password, totpCode, turnstileToken) => {
    try {
      const payload: Record<string, string> = { email, password };
      if (totpCode && totpCode.trim()) payload.totpCode = totpCode.trim();
      if (turnstileToken && turnstileToken.trim()) payload.turnstileToken = turnstileToken.trim();
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: data.error || 'Sign in failed.' };
      if (data.mfaRequired) return { ok: false, mfaRequired: true };
      set({ activeNoteId: null, ...EMPTY_CHAT_STATE });
      await get().hydrate({ silent: true });
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error during sign in.' };
    }
  },

  authCompleteOAuthMfa: async (totpCode) => {
    try {
      const res = await fetch('/api/auth/oauth/mfa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ totpCode: totpCode.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: data.error || 'Verification failed.' };
      set({ activeNoteId: null, ...EMPTY_CHAT_STATE });
      await get().hydrate({ silent: true });
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error during two-factor verification.' };
    }
  },

  authLogout: async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    set({ activeNoteId: null, ...EMPTY_CHAT_STATE });
    await get().hydrate({ silent: true });
  },

  authForgotPassword: async (email, turnstileToken) => {
    try {
      const payload: Record<string, string> = { email };
      if (turnstileToken && turnstileToken.trim()) payload.turnstileToken = turnstileToken.trim();
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        return { ok: false, error: data.error || 'Could not send the reset email.' };
      }
      return {
        ok: true,
        message:
          data.message ||
          'If an account exists for that email, a password reset link is on its way.',
      };
    } catch {
      return { ok: false, error: 'Network error while requesting a password reset.' };
    }
  },

  ensureAiThread: async () => {
    const seq = ++aiEnsureSeq;
    const s = get();
    // Nothing to resolve before the workspace (and its thread list) has loaded.
    if (!s.dbConnected) return;
    // The scope resets to the thread's default whenever the shown thread changes.
    const prevActiveId = s.aiActiveThreadId;

    const pinned = s.aiPinnedThreadId ? s.aiThreads.find((t) => t.id === s.aiPinnedThreadId) : undefined;
    if (s.aiPinnedThreadId && !pinned) set({ aiPinnedThreadId: null });

    // Which thread should be showing: the hand-picked one, else the current
    // view's notebook, else whatever was last active (workspace chat by default).
    let target: { id: string | null; key: AiThreadKey };
    if (pinned) {
      target = { id: pinned.id, key: threadKeyOf(pinned) };
    } else {
      const viewKey = aiThreadKeyForView(s.view, s.notebooks);
      if (viewKey) {
        target = { id: findThread(s.aiThreads, viewKey)?.id ?? null, key: viewKey };
      } else {
        const active = s.aiActiveThreadId ? s.aiThreads.find((t) => t.id === s.aiActiveThreadId) : undefined;
        if (active) {
          target = { id: active.id, key: threadKeyOf(active) };
        } else {
          // Nothing suitable (first load, or the active chat was deleted): the workspace chat.
          target = { id: findThread(s.aiThreads, WORKSPACE_THREAD_KEY)?.id ?? null, key: WORKSPACE_THREAD_KEY };
        }
      }
    }

    let kind = target.key.kind;
    try {
      if (!target.id) {
        // First time this scope is opened: get-or-create the thread with its messages.
        const data = await fetchOrCreateThread(target.key);
        if (!data || seq !== aiEnsureSeq) return; // keep showing the current thread; the next navigation retries
        target.id = data.thread.id;
        kind = data.thread.kind;
        set((cur) => withLoadedThread(cur, data));
      } else if (!s.aiThreadsById[target.id]?.loaded) {
        const res = await fetch(`/api/ai/chat/threads/${target.id}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as ThreadLoadResponse;
        if (seq !== aiEnsureSeq) return;
        kind = data.thread.kind;
        set((cur) => withLoadedThread(cur, data));
      }
    } catch {
      return; // offline or transient: leave the current thread in place
    }
    if (seq !== aiEnsureSeq || !target.id) return;
    set((cur) => {
      // A different thread starts on its own default search scope.
      const aiScope = prevActiveId === target.id ? cur.aiScope : defaultScopeForThread(kind);
      if (cur.aiActiveThreadId === target.id && cur.aiScope === aiScope) return cur;
      return { aiActiveThreadId: target.id, aiScope };
    });
  },

  pinAiThread: async (threadId) => {
    set({ aiPinnedThreadId: threadId });
    await get().ensureAiThread();
  },

  pinAiThreadByKey: async (key) => {
    const seq = ++aiEnsureSeq;
    const s = get();
    if (!s.dbConnected) return;
    const existing = findThread(s.aiThreads, key);
    if (existing) {
      await get().pinAiThread(existing.id);
      return;
    }
    // A notebook that has never been opened has no chat yet: create it now.
    const data = await fetchOrCreateThread(key);
    if (!data || seq !== aiEnsureSeq) return;
    set((cur) => ({ ...withLoadedThread(cur, data), aiPinnedThreadId: data.thread.id }));
    await get().ensureAiThread();
  },

  refreshAiThreads: async () => {
    try {
      const res = await fetch('/api/ai/chat/threads', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { threads?: AiThreadMeta[] };
      set((s) => reconcileAiThreads(s, data.threads));
    } catch {
      // ignore transient errors
    }
  },

  pushAiMessage: (threadId, msg) =>
    set((s) => ({
      aiThreadsById: withThreadState(s, threadId, (t) => ({ ...t, messages: [...t.messages, msg] })),
    })),
  updateLastAiMessage: (threadId, updater) =>
    set((s) => ({
      aiThreadsById: withThreadState(s, threadId, (t) => {
        if (t.messages.length === 0) return t;
        const copy = [...t.messages];
        copy[copy.length - 1] = updater(copy[copy.length - 1]);
        return { ...t, messages: copy };
      }),
    })),
  updateAiMessage: (threadId, index, updater) =>
    set((s) => ({
      aiThreadsById: withThreadState(s, threadId, (t) => {
        const msg = t.messages[index];
        if (!msg) return t;
        const copy = [...t.messages];
        copy[index] = updater(msg);
        return { ...t, messages: copy };
      }),
    })),
  decideAgentToolApproval: async (threadId, messageIndex, toolCallId, approvalId, decision) => {
    try {
      const existingCall = get()
        .aiThreadsById[threadId]?.messages[messageIndex]?.toolCalls?.find(
          (c) => c.id === toolCallId
        );
      const res = await fetch(`/api/ai/chat/approvals/${approvalId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        name?: string;
        output?: string;
        error?: boolean;
        errorMessage?: string;
        message?: string;
        status?: string;
        preview?: ApprovalPreview | null;
        uiAction?: { type?: string; eventId?: string };
      };
      if (!res.ok) {
        const message =
          (typeof data.error === 'string' ? data.error : '') ||
          (typeof data.message === 'string' ? data.message : '') ||
          'Could not apply the decision.';
        // The target changed since the proposal: refresh the preview and keep
        // the approval pending so the user re-reviews before approving again.
        if (res.status === 409 && data.status === 'stale' && data.preview) {
          get().updateAiMessage(threadId, messageIndex, (msg) => ({
            ...msg,
            toolCalls: (msg.toolCalls || []).map((call) =>
              call.id === toolCallId
                ? { ...call, approvalPreview: data.preview ?? call.approvalPreview, approvalNotice: message }
                : call
            ),
          }));
          return { ok: false, message };
        }
        // The approval expired or was already decided elsewhere: reflect the
        // terminal state locally so the buttons disappear and don't loop.
        const terminal =
          res.status === 409 || res.status === 410
            ? data.status === 'expired' || res.status === 410
              ? ('expired' as const)
              : data.status === 'rejected'
              ? ('rejected' as const)
              : data.status === 'approved'
              ? ('approved' as const)
              : null
            : null;
        if (terminal) {
          get().updateAiMessage(threadId, messageIndex, (msg) => ({
            ...msg,
            toolCalls: (msg.toolCalls || []).map((call) =>
              call.id === toolCallId
                ? {
                    ...call,
                    approvalStatus: terminal,
                    ...(data.preview ? { approvalPreview: data.preview } : {}),
                    status: 'error' as const,
                    error: true,
                    output: JSON.stringify({ error: message }),
                  }
                : call
            ),
          }));
        }
        return { ok: false, message };
      }
      const approved = decision === 'approve';
      get().updateAiMessage(threadId, messageIndex, (msg) => ({
        ...msg,
        toolCalls: (msg.toolCalls || []).map((call) =>
          call.id === toolCallId
            ? {
                ...call,
                approvalStatus: approved ? 'approved' : 'rejected',
                approvalNotice: null,
                status: approved ? (data.error ? 'error' : 'complete') : 'error',
                error: approved ? Boolean(data.error) : true,
                output: data.output ?? call.output,
              }
            : call
        ),
      }));

      // Reconcile local workspace state immediately after an approved write tool
      // succeeds — critical on serverless deployments where SSE push is disabled.
      if (approved && !data.error) {
        lastWorkspaceEtag = null;
        const toolName = data.name || existingCall?.name || '';
        const callArgs = existingCall?.arguments ?? {};
        let parsedOutput: Record<string, unknown> | null = null;
        if (typeof data.output === 'string' && data.output.trim()) {
          try {
            const parsed = JSON.parse(data.output) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              parsedOutput = parsed as Record<string, unknown>;
            }
          } catch {
            // ignore non-JSON output
          }
        }
        const targetNoteId =
          (typeof parsedOutput?.noteId === 'string' && parsedOutput.noteId) ||
          (typeof callArgs.noteId === 'string' && callArgs.noteId) ||
          null;

        const clearPendingForNote = (noteId: string) => {
          const timer = pendingTimers.get(noteId);
          if (timer) {
            clearTimeout(timer);
            pendingTimers.delete(noteId);
          }
        };

        const refreshSingleNote = async (noteId: string) => {
          try {
            const noteRes = await fetch(`/api/notes/${encodeURIComponent(noteId)}`, {
              cache: 'no-store',
            });
            if (!noteRes.ok) return;
            const freshNote = (await noteRes.json()) as Note;
            if (!freshNote || !freshNote.id) return;
            set((state) => {
              const exists = state.notes.some((n) => n.id === freshNote.id);
              const nextNotes = exists
                ? state.notes.map((n) => (n.id === freshNote.id ? freshNote : n))
                : [freshNote, ...state.notes];
              return { notes: nextNotes };
            });
          } catch {
            // fallback to full sync if single-note refresh fails
            void get().syncFromServer();
          }
        };

        if (toolName === 'replace_note_content' && targetNoteId) {
          clearPendingForNote(targetNoteId);
          if (typeof callArgs.content === 'string') {
            const nextContent = callArgs.content;
            const nowMs = Date.now();
            set((state) => ({
              notes: state.notes.map((n) =>
                n.id === targetNoteId ? { ...n, content: nextContent, updatedAt: nowMs } : n
              ),
            }));
          }
          void refreshSingleNote(targetNoteId);
        } else if ((toolName === 'append_to_note' || toolName === 'update_note') && targetNoteId) {
          clearPendingForNote(targetNoteId);
          await refreshSingleNote(targetNoteId);
          if (toolName === 'update_note' && typeof callArgs.folder === 'string') {
            void get().refreshNotebooks();
          }
        } else if (toolName === 'delete_note' && targetNoteId) {
          clearPendingForNote(targetNoteId);
          set((state) => {
            const remaining = state.notes.filter((n) => n.id !== targetNoteId);
            const nextActive =
              state.activeNoteId === targetNoteId
                ? resolveActiveNoteId(null, remaining, {
                    view: state.view,
                    notebooks: state.notebooks,
                    rememberedByView: lastActiveNoteByView,
                    sortBy: state.sortBy,
                  })
                : state.activeNoteId;
            return { notes: remaining, activeNoteId: nextActive };
          });
          void get().refreshTrash();
        } else if (
          toolName === 'create_calendar_event' ||
          toolName === 'update_calendar_event' ||
          toolName === 'delete_calendar_event'
        ) {
          void get().refreshCalendarEvents();
        } else if (toolName === 'create_note' || toolName === 'add_flashcards') {
          void get().syncFromServer();
        }
      }

      return { ok: true, output: data.output, error: Boolean(data.error) };
    } catch {
      return { ok: false, message: 'Network error while applying the decision.' };
    }
  },
  setAiThreadCompactedCount: (threadId, count) =>
    set((s) => ({ aiThreadsById: withThreadState(s, threadId, (t) => ({ ...t, compactedCount: count })) })),
  clearAiMessages: async (threadId) => {
    if (threadId) {
      set((s) => ({
        aiThreadsById: withThreadState(s, threadId, (t) => ({ ...t, messages: [], summary: '', compactedCount: 0 })),
      }));
      await fetch(`/api/ai/chat?threadId=${encodeURIComponent(threadId)}`, {
        method: 'DELETE',
        headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
      }).catch(() => {});
      return;
    }
    set((s) => ({
      aiThreadsById: Object.fromEntries(
        Object.entries(s.aiThreadsById).map(([id, t]) => [
          id,
          { ...t, messages: [], summary: '', compactedCount: 0 },
        ])
      ),
    }));
    await fetch('/api/ai/chat', {
      method: 'DELETE',
      headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
    }).catch(() => {});
  },
  deleteAiThread: async (threadId) => {
    const res = await fetch(`/api/ai/chat/threads/${threadId}`, {
      method: 'DELETE',
      headers: { 'x-folio-client-id': FOLIO_CLIENT_ID },
    }).catch(() => null);
    if (!res || (res.status !== 404 && !res.ok)) return;
    set((s) => {
      const aiThreadsById = { ...s.aiThreadsById };
      delete aiThreadsById[threadId];
      return {
        aiThreads: s.aiThreads.filter((t) => t.id !== threadId),
        aiThreadsById,
        aiPinnedThreadId: s.aiPinnedThreadId === threadId ? null : s.aiPinnedThreadId,
      };
    });
    await get().ensureAiThread();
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
      recentlyCreatedNotes.clear();
      for (const key of Object.keys(lastActiveNoteByView)) delete lastActiveNoteByView[key];
      set({
        notebooks: [],
        notes: [],
        recipes: [],
        proposals: [],
        trashNotes: [],
        calendarEvents: [],
        activeNoteId: null,
        view: 'all',
        activeTag: null,
        searchQuery: '',
        sortBy: 'updated',
        ...EMPTY_CHAT_STATE,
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
        const result = await patchNoteOnServer(id, note);
        if (result.ok) {
          useWorkspaceStore.setState((s) => ({
            notes: s.notes.map((n) => {
              if (n.id !== id) return n;
              if (n.folder !== note.folder || n.content !== note.content || n.title !== note.title) {
                return n;
              }
              return applyServerNotePlacement(n, result);
            }),
          }));
        } else if (!shouldNeverQueueForRetry(result.status)) {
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
