import { extractTasks } from '@/lib/parsers/noteParser';
import type { Note, Notebook, ParsedTask, WorkspaceView } from '@/lib/types';

export type NoteSortBy = 'updated' | 'created' | 'title';

const FULL_CANVAS_LIST: readonly WorkspaceView[] = [
  'tasks',
  'graph',
  'calendar',
  'database',
  'whiteboard',
  'study',
];

export const FULL_CANVAS_VIEWS: ReadonlySet<WorkspaceView> = new Set<WorkspaceView>(FULL_CANVAS_LIST);

export function isFullCanvasView(view: WorkspaceView): boolean {
  return FULL_CANVAS_VIEWS.has(view);
}

/** Whether a note belongs to no notebook ("Unfiled"). */
export function isNoteUnfiled(note: Pick<Note, 'notebookId' | 'folder'>): boolean {
  return !note.notebookId && (!note.folder || note.folder === 'Unfiled');
}

/**
 * Whether a note belongs to the named notebook. Matches by canonical notebookId
 * when available, falling back to `folder` when `notebookId` is absent or the
 * notebook record is not yet in `notebooks`.
 */
export function isNoteInNotebook(
  note: Pick<Note, 'notebookId' | 'folder'>,
  notebookName: string,
  notebooks?: readonly Notebook[]
): boolean {
  if (notebookName === 'Unfiled') {
    return isNoteUnfiled(note);
  }
  const nb = notebooks?.find((b) => b.name === notebookName);
  if (nb) {
    if (note.notebookId) return note.notebookId === nb.id;
    return note.folder === nb.name;
  }
  return note.folder === notebookName;
}

/** Count notes belonging to a specific notebook id/name. */
export function countNotesInNotebook(
  notes: readonly Pick<Note, 'notebookId' | 'folder'>[],
  notebook: Pick<Notebook, 'id' | 'name'>
): number {
  let count = 0;
  for (const n of notes) {
    if (n.notebookId) {
      if (n.notebookId === notebook.id) count += 1;
    } else if (n.folder === notebook.name) {
      count += 1;
    }
  }
  return count;
}

/**
 * Structural view membership (ignores transient searchQuery / activeTag filters
 * so typing in the search box never pulls the active note out of the editor).
 */
export function isNoteInStructuralView(
  note: Note,
  view: WorkspaceView,
  opts?: {
    notebooks?: readonly Notebook[];
    tasksByNote?: ReadonlyMap<string, ParsedTask[]>;
    now?: number;
  }
): boolean {
  if (view === 'trash') return false;
  if (view === 'archive') return Boolean(note.archived);
  if (note.archived) return false;
  if (view === 'unfiled') return isNoteUnfiled(note);
  if (view === 'pinned') return Boolean(note.pinned);
  if (view === 'transcripts') {
    return Boolean(note.hasTranscript || (note.transcript && note.transcript.length > 0));
  }
  if (view === 'daily') return note.type === 'Daily';
  if (view === 'smart:recent') {
    return (opts?.now ?? Date.now()) - note.updatedAt <= 7 * 86400 * 1000;
  }
  if (view === 'smart:meetings') {
    return (
      note.type === 'Meeting' ||
      Boolean(note.hasTranscript || (note.transcript && note.transcript.length > 0))
    );
  }
  if (view === 'smart:tasks') {
    const tasks = opts?.tasksByNote?.get(note.id) ?? extractTasks(note.content);
    return tasks.some((t) => !t.done);
  }
  if (view === 'smart:clips') return note.type === 'Web Clip';
  if (view === 'smart:private') return Boolean(note.isPrivate);
  if (view.startsWith('folder:')) {
    return isNoteInNotebook(note, view.slice(7), opts?.notebooks);
  }
  return true;
}

export function sortNotesForView(
  notes: readonly Note[],
  view: WorkspaceView,
  sortBy: NoteSortBy
): Note[] {
  return [...notes].sort((a, b) => {
    if (a.pinned !== b.pinned && view !== 'archive') return a.pinned ? -1 : 1;
    if (sortBy === 'title') return a.title.localeCompare(b.title);
    if (sortBy === 'created') return b.createdAt - a.createdAt;
    return b.updatedAt - a.updatedAt;
  });
}

export function filterAndSortNotes(
  notes: readonly Note[],
  criteria: {
    view: WorkspaceView;
    notebooks?: readonly Notebook[];
    activeTag?: string | null;
    searchQuery?: string;
    sortBy?: NoteSortBy;
    tasksByNote?: ReadonlyMap<string, ParsedTask[]>;
    now?: number;
  }
): Note[] {
  const {
    view,
    notebooks,
    activeTag,
    searchQuery = '',
    sortBy = 'updated',
    tasksByNote,
    now,
  } = criteria;
  let list = notes.filter((n) =>
    isNoteInStructuralView(n, view, { notebooks, tasksByNote, now })
  );
  if (activeTag) {
    list = list.filter((n) => n.tags.includes(activeTag));
  }
  const q = searchQuery.trim().toLowerCase();
  if (q) {
    list = list.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
    );
  }
  return sortNotesForView(list, view, sortBy);
}

/**
 * Resolve which note should be active for `view`:
 * 1. Keep `currentActiveId` if it belongs to `view`.
 * 2. Restore `rememberedByView[view]` if it belongs to `view`.
 * 3. Otherwise pick the first sorted note in `view` (or `null` when empty).
 */
export function resolveViewActiveNoteId(input: {
  view: WorkspaceView;
  currentActiveId: string | null;
  rememberedByView?: Readonly<Record<string, string>>;
  notes: readonly Note[];
  notebooks?: readonly Notebook[];
  sortBy?: NoteSortBy;
  now?: number;
}): string | null {
  const {
    view,
    currentActiveId,
    rememberedByView,
    notes,
    notebooks,
    sortBy = 'updated',
    now,
  } = input;

  if (view === 'trash') return null;
  const structural = sortNotesForView(
    notes.filter((n) => isNoteInStructuralView(n, view, { notebooks, now })),
    view,
    sortBy
  );

  if (currentActiveId && structural.some((n) => n.id === currentActiveId)) {
    return currentActiveId;
  }

  const rememberedId = rememberedByView?.[view];
  if (rememberedId && structural.some((n) => n.id === rememberedId)) {
    return rememberedId;
  }

  return structural[0]?.id ?? null;
}

/**
 * After the currently open note is moved to `folder`, which view (if any)
 * should follow it? Only views whose list the note would otherwise vanish from
 * (a notebook, Unfiled, All Notes) switch; other views keep their own list.
 */
export function resolveViewAfterMove(view: WorkspaceView, folder: string): WorkspaceView | null {
  if (view.startsWith('folder:') || view === 'unfiled' || view === 'all') {
    return folder === 'Unfiled' ? 'unfiled' : (`folder:${folder}` as WorkspaceView);
  }
  return null;
}

export interface MoveTarget {
  /** Notebook name, or 'Unfiled' for the default notebook. */
  folder: string;
  label: string;
  count: number;
  /** True when the note already lives here. */
  current: boolean;
}

/**
 * Ordered destinations for a "Move to" menu: Unfiled first, then every
 * notebook, each with its note count and whether it is the current location.
 */
export function getMoveTargets(input: {
  notebooks: readonly Notebook[];
  notes: readonly Pick<Note, 'notebookId' | 'folder'>[];
  currentFolder: string;
}): MoveTarget[] {
  const { notebooks, notes, currentFolder } = input;
  const targets: MoveTarget[] = [
    {
      folder: 'Unfiled',
      label: 'Unfiled',
      count: notes.filter(isNoteUnfiled).length,
      current: currentFolder === 'Unfiled',
    },
  ];
  for (const nb of notebooks) {
    targets.push({
      folder: nb.name,
      label: nb.name,
      count: countNotesInNotebook(notes, nb),
      current: nb.name === currentFolder,
    });
  }
  return targets;
}

const VIEW_LABELS: Record<string, string> = {
  all: 'All Notes',
  unfiled: 'Unfiled',
  daily: 'Daily Notes',
  pinned: 'Pinned',
  transcripts: 'Transcripts',
  archive: 'Archive',
  trash: 'Trash',
  calendar: 'Calendar',
  database: 'Database',
  whiteboard: 'Whiteboard',
  study: 'Study Mode',
  graph: 'Knowledge Graph',
  tasks: 'Action Items',
  'smart:recent': 'Recent (7d)',
  'smart:meetings': 'Meetings',
  'smart:tasks': 'Has Open Tasks',
  'smart:clips': 'Web Clips',
  'smart:private': 'Private / Locked',
};

export function getViewDisplayTitle(view: WorkspaceView): string {
  if (view.startsWith('folder:')) {
    return view.slice(7) || 'Notebook';
  }
  return VIEW_LABELS[view] ?? view;
}
