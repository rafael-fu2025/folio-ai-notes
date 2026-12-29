import type { AiScope, AiThreadKind, AiThreadMeta, Notebook, WorkspaceView } from '@/lib/types';

/**
 * Pure, client-safe rules for notebook-scoped AI chats (no DOM, no network),
 * so the "which chat am I in?" logic can be unit-tested directly.
 *
 * Rule: opening All Notes, Unfiled, or a notebook switches the assistant to
 * that scope's chat (`All notebooks`, `Unfiled`, or the notebook). Views that
 * are not a notebook scope (Daily, Calendar, Tasks, …) leave the chat alone.
 */

/** Identifies a thread by what it is attached to, rather than by row id. */
export interface AiThreadKey {
  kind: AiThreadKind;
  notebookId: string | null;
}

export const WORKSPACE_THREAD_KEY: AiThreadKey = { kind: 'workspace', notebookId: null };

/** The thread a view maps to, or null when the view is not a notebook scope. */
export function aiThreadKeyForView(
  view: WorkspaceView,
  notebooks: readonly Pick<Notebook, 'id' | 'name'>[]
): AiThreadKey | null {
  if (view === 'all') return WORKSPACE_THREAD_KEY;
  if (view === 'unfiled') return { kind: 'unfiled', notebookId: null };
  if (!view.startsWith('folder:')) return null;
  const name = view.slice(7);
  const notebook = notebooks.find((nb) => nb.name.toLowerCase() === name.toLowerCase());
  return notebook ? { kind: 'notebook', notebookId: notebook.id } : null;
}

export function sameThreadKey(
  a: AiThreadKey | null | undefined,
  b: AiThreadKey | null | undefined
): boolean {
  if (!a || !b) return false;
  return a.kind === b.kind && a.notebookId === b.notebookId;
}

/** A notebook thread whose notebook no longer exists. Kept as a previous chat. */
export function isArchivedThread(thread: Pick<AiThreadMeta, 'kind' | 'notebookId'>): boolean {
  return thread.kind === 'notebook' && thread.notebookId === null;
}

export function threadKeyOf(thread: AiThreadMeta): AiThreadKey {
  return { kind: thread.kind, notebookId: thread.notebookId };
}

/** The live (non-archived) thread attached to a scope, if one exists yet. */
export function findThread(
  threads: readonly AiThreadMeta[],
  key: AiThreadKey
): AiThreadMeta | undefined {
  return threads.find((t) => !isArchivedThread(t) && sameThreadKey(threadKeyOf(t), key));
}

/**
 * Whether navigating between two views makes the chat follow a notebook.
 * Entering a notebook view from anywhere else follows it (and clears a manual
 * choice); re-entering the notebook you are already in, or leaving notebooks,
 * leaves the current chat alone.
 */
export function shouldFollowView(
  fromView: WorkspaceView,
  toView: WorkspaceView,
  notebooks: readonly Pick<Notebook, 'id' | 'name'>[]
): boolean {
  const toKey = aiThreadKeyForView(toView, notebooks);
  if (!toKey) return false;
  return !sameThreadKey(aiThreadKeyForView(fromView, notebooks), toKey);
}

/** Search scope a thread starts with: its own notebook, or everything for the workspace chat. */
export function defaultScopeForThread(kind: AiThreadKind): AiScope {
  return kind === 'workspace' ? 'all' : 'notebook';
}

/** Scope choices offered in the composer, in display order. */
export function scopeOptionsForThread(kind: AiThreadKind, hasOpenNote: boolean): AiScope[] {
  const options: AiScope[] = [defaultScopeForThread(kind)];
  if (hasOpenNote) options.push('note');
  options.push('meetings');
  if (kind !== 'workspace') options.push('all');
  return options;
}

/** A scope that is valid for the thread; otherwise its default. */
export function validScopeForThread(
  kind: AiThreadKind,
  scope: AiScope | undefined,
  hasOpenNote: boolean
): AiScope {
  const allowed = scopeOptionsForThread(kind, hasOpenNote);
  return scope && allowed.includes(scope) ? scope : defaultScopeForThread(kind);
}

/** Display name: the notebook's current name while it exists, else the stored title. */
export function aiThreadLabel(
  thread: AiThreadMeta,
  notebooks: readonly Pick<Notebook, 'id' | 'name'>[] = []
): string {
  if (thread.kind === 'notebook' && thread.notebookId) {
    const live = notebooks.find((nb) => nb.id === thread.notebookId);
    if (live) return live.name;
  }
  return thread.title || (thread.kind === 'workspace' ? 'All notebooks' : 'Unfiled');
}

/** True while any message in the thread is still streaming. */
export function isThreadStreaming<T extends { streaming?: boolean }>(messages: readonly T[]): boolean {
  return messages.some((m) => m.streaming);
}
