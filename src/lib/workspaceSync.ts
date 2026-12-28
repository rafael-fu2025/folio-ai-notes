import type { Note, Notebook, WorkspaceView } from '@/lib/types';
import { resolveViewActiveNoteId, type NoteSortBy } from '@/lib/noteViews';

/**
 * Pure helpers for reconciling server state with local workspace state.
 * Extracted from the store so the race-prone merge rules can be unit tested
 * without a DOM or a running server.
 */

export interface PendingDeleteSets {
  noteIds: ReadonlySet<string>;
  notebookIds: ReadonlySet<string>;
}

/**
 * Decide whether a note with local pending work should keep its local copy
 * instead of accepting the server snapshot.
 */
export function shouldKeepLocalNote(
  noteId: string,
  pending: {
    hasPendingTimer: boolean;
    hasInFlightSave: boolean;
    queuedIds: ReadonlySet<string>;
  }
): boolean {
  return pending.hasPendingTimer || pending.hasInFlightSave || pending.queuedIds.has(noteId);
}

/**
 * Merge server notes with local notes:
 * - notes with deferred deletes are excluded
 * - notes in a notebook with a deferred delete are detached to "Unfiled"
 * - notes with unsaved/pending local changes keep the local copy
 * - freshly created local notes that a stale server snapshot does not include
 *   yet are kept (so an in-flight sync started before the create cannot drop
 *   the new note)
 * - server notes are otherwise authoritative (and new server notes are added)
 */
export function mergeServerNotes(input: {
  serverNotes: Note[];
  localNotes: Note[];
  pendingDeletes: PendingDeleteSets;
  queuedIds: ReadonlySet<string>;
  hasPendingTimer: (noteId: string) => boolean;
  hasInFlightSave: (noteId: string) => boolean;
  /** Local note ids created just now that a stale snapshot may not include yet. */
  preserveLocalIds?: ReadonlySet<string>;
}): Note[] {
  const {
    serverNotes,
    localNotes,
    pendingDeletes,
    queuedIds,
    hasPendingTimer,
    hasInFlightSave,
    preserveLocalIds,
  } = input;
  const localById = new Map(localNotes.map((n) => [n.id, n]));
  const merged: Note[] = [];
  const seen = new Set<string>();

  for (const serverNote of serverNotes) {
    if (pendingDeletes.noteIds.has(serverNote.id)) continue;

    let note = serverNote;
    if (note.notebookId && pendingDeletes.notebookIds.has(note.notebookId)) {
      note = { ...note, notebookId: null, folder: 'Unfiled' };
    }

    const keepLocal = shouldKeepLocalNote(note.id, {
      hasPendingTimer: hasPendingTimer(note.id),
      hasInFlightSave: hasInFlightSave(note.id),
      queuedIds,
    });
    if (keepLocal) {
      const local = localById.get(note.id);
      if (local) {
        const mappedLocal =
          local.notebookId && pendingDeletes.notebookIds.has(local.notebookId)
            ? { ...local, notebookId: null, folder: 'Unfiled' }
            : local;
        merged.push(mappedLocal);
        seen.add(note.id);
        continue;
      }
    }
    merged.push(note);
    seen.add(note.id);
  }

  if (preserveLocalIds && preserveLocalIds.size > 0) {
    for (const local of localNotes) {
      if (seen.has(local.id) || pendingDeletes.noteIds.has(local.id)) continue;
      if (!preserveLocalIds.has(local.id)) continue;
      merged.unshift(local);
    }
  }

  return merged;
}

/**
 * Compute the next active note id after a server sync:
 * - when `opts.view` is provided, keep or pick a note belonging to that view
 *   (falling back to remembered selection or null when empty)
 * - otherwise keep the current selection if it still exists, or pick the first
 *   non-archived note.
 */
export function resolveActiveNoteId(
  currentActiveId: string | null,
  notes: Note[],
  opts?: {
    view?: WorkspaceView;
    notebooks?: readonly Notebook[];
    rememberedByView?: Readonly<Record<string, string>>;
    sortBy?: NoteSortBy;
  }
): string | null {
  if (opts?.view) {
    return resolveViewActiveNoteId({
      view: opts.view,
      currentActiveId,
      rememberedByView: opts.rememberedByView,
      notes,
      notebooks: opts.notebooks,
      sortBy: opts.sortBy,
    });
  }
  if (currentActiveId && notes.some((n) => n.id === currentActiveId)) {
    return currentActiveId;
  }
  return notes.find((n) => !n.archived)?.id ?? null;
}

export type SyncResource =
  | 'note'
  | 'notebook'
  | 'transcript'
  | 'calendar'
  | 'recipe'
  | 'proposal'
  | 'workspace';

export interface SyncEventPayload {
  resource?: string;
  id?: string;
  clientId?: string | null;
}

/**
 * Choose the cheapest correct reaction to a workspace SSE event:
 * - ignore echoes of our own writes
 * - note/transcript events with an id -> refetch just that note
 * - calendar/notebook/recipe/proposal -> refetch that resource list
 * - workspace or anything else -> full workspace sync
 */
export function planSyncReaction(
  payload: SyncEventPayload,
  clientId: string
): { kind: 'ignore' } | { kind: 'note'; noteId: string } | { kind: 'resource'; resource: 'calendar' | 'notebook' | 'recipe' | 'proposal' } | { kind: 'full' } {
  if (payload.clientId && payload.clientId === clientId) return { kind: 'ignore' };
  const resource = payload.resource;
  if ((resource === 'note' || resource === 'transcript') && payload.id) {
    return { kind: 'note', noteId: payload.id };
  }
  if (
    resource === 'calendar' ||
    resource === 'notebook' ||
    resource === 'recipe' ||
    resource === 'proposal'
  ) {
    return { kind: 'resource', resource };
  }
  return { kind: 'full' };
}
