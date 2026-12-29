import { describe, expect, it } from 'vitest';
import {
  aiThreadKeyForView,
  aiThreadLabel,
  defaultScopeForThread,
  findThread,
  isArchivedThread,
  isThreadStreaming,
  sameThreadKey,
  scopeOptionsForThread,
  shouldFollowView,
  threadKeyOf,
  validScopeForThread,
} from '@/lib/aiThreads';
import type { AiChatMessage, AiThreadMeta, Notebook } from '@/lib/types';

const NB_A: Notebook = { id: 'nb-a', name: 'Alpha', createdAt: 1 };
const NB_B: Notebook = { id: 'nb-b', name: 'Work Notes', createdAt: 2 };
const NOTEBOOKS = [NB_A, NB_B];

const meta = (over: Partial<AiThreadMeta>): AiThreadMeta => ({
  id: 't',
  kind: 'workspace',
  notebookId: null,
  title: 'All notebooks',
  createdAt: 1,
  updatedAt: 1,
  messageCount: 0,
  ...over,
});

const WORKSPACE = meta({ id: 't-ws' });
const ALPHA = meta({ id: 't-a', kind: 'notebook', notebookId: NB_A.id, title: 'Alpha', messageCount: 3 });
const UNFILED = meta({ id: 't-u', kind: 'unfiled', title: 'Unfiled' });
const ARCHIVED = meta({ id: 't-old', kind: 'notebook', notebookId: null, title: 'Gone', messageCount: 5 });
const THREADS = [WORKSPACE, ALPHA, UNFILED, ARCHIVED];

describe('aiThreadKeyForView', () => {
  it('maps notebook views to that notebook, matching names case-insensitively', () => {
    expect(aiThreadKeyForView('folder:Alpha', NOTEBOOKS)).toEqual({ kind: 'notebook', notebookId: NB_A.id });
    expect(aiThreadKeyForView('folder:work notes', NOTEBOOKS)).toEqual({ kind: 'notebook', notebookId: NB_B.id });
  });

  it('maps All Notes to the workspace thread, Unfiled to unfiled, and non-notebook views to nothing', () => {
    expect(aiThreadKeyForView('all', NOTEBOOKS)).toEqual({ kind: 'workspace', notebookId: null });
    expect(aiThreadKeyForView('unfiled', NOTEBOOKS)).toEqual({ kind: 'unfiled', notebookId: null });
    for (const view of ['daily', 'pinned', 'archive', 'smart:recent', 'database'] as const) {
      expect(aiThreadKeyForView(view, NOTEBOOKS)).toBeNull();
    }
  });

  it('returns null for a folder view whose notebook no longer exists', () => {
    expect(aiThreadKeyForView('folder:Deleted', NOTEBOOKS)).toBeNull();
  });
});

describe('shouldFollowView', () => {
  it('follows when a different notebook or All Notes is opened', () => {
    expect(shouldFollowView('all', 'folder:Alpha', NOTEBOOKS)).toBe(true);
    expect(shouldFollowView('folder:Alpha', 'all', NOTEBOOKS)).toBe(true);
    expect(shouldFollowView('folder:Alpha', 'folder:Work Notes', NOTEBOOKS)).toBe(true);
    expect(shouldFollowView('unfiled', 'folder:Alpha', NOTEBOOKS)).toBe(true);
    expect(shouldFollowView('folder:Alpha', 'unfiled', NOTEBOOKS)).toBe(true);
  });

  it('leaves the chat alone when re-entering the same view or opening non-notebook views', () => {
    expect(shouldFollowView('folder:Alpha', 'folder:Alpha', NOTEBOOKS)).toBe(false);
    expect(shouldFollowView('all', 'all', NOTEBOOKS)).toBe(false);
    expect(shouldFollowView('all', 'daily', NOTEBOOKS)).toBe(false);
  });
});

describe('thread identity helpers', () => {
  it('compares keys by kind and notebook', () => {
    expect(sameThreadKey({ kind: 'notebook', notebookId: 'a' }, { kind: 'notebook', notebookId: 'a' })).toBe(true);
    expect(sameThreadKey({ kind: 'notebook', notebookId: 'a' }, { kind: 'unfiled', notebookId: null })).toBe(false);
    expect(sameThreadKey(null, { kind: 'workspace', notebookId: null })).toBe(false);
  });

  it('treats only notebook threads without a notebook as archived', () => {
    expect(isArchivedThread(ARCHIVED)).toBe(true);
    expect(isArchivedThread(ALPHA)).toBe(false);
    expect(isArchivedThread(UNFILED)).toBe(false);
    expect(isArchivedThread(WORKSPACE)).toBe(false);
  });

  it('finds the live thread for a scope and never an archived one', () => {
    expect(findThread(THREADS, { kind: 'notebook', notebookId: NB_A.id })?.id).toBe('t-a');
    expect(findThread(THREADS, { kind: 'workspace', notebookId: null })?.id).toBe('t-ws');
    expect(findThread(THREADS, { kind: 'notebook', notebookId: 'missing' })).toBeUndefined();
    expect(threadKeyOf(ALPHA)).toEqual({ kind: 'notebook', notebookId: NB_A.id });
  });
});

describe('scopes', () => {
  it('defaults a notebook chat to its notebook and the workspace chat to everything', () => {
    expect(defaultScopeForThread('notebook')).toBe('notebook');
    expect(defaultScopeForThread('unfiled')).toBe('notebook');
    expect(defaultScopeForThread('workspace')).toBe('all');
  });

  it('offers the notebook scope only inside a notebook chat and "this note" only with a note open', () => {
    expect(scopeOptionsForThread('notebook', true)).toEqual(['notebook', 'note', 'meetings', 'all']);
    expect(scopeOptionsForThread('notebook', false)).toEqual(['notebook', 'meetings', 'all']);
    expect(scopeOptionsForThread('workspace', true)).toEqual(['all', 'note', 'meetings']);
    expect(scopeOptionsForThread('workspace', false)).toEqual(['all', 'meetings']);
  });

  it('falls back to the default for a scope the thread cannot offer', () => {
    expect(validScopeForThread('workspace', 'notebook', true)).toBe('all');
    expect(validScopeForThread('notebook', 'note', false)).toBe('notebook');
    expect(validScopeForThread('notebook', 'all', true)).toBe('all');
    expect(validScopeForThread('unfiled', undefined, false)).toBe('notebook');
  });
});

describe('aiThreadLabel', () => {
  it('prefers the notebook’s current name and falls back to the stored title', () => {
    expect(aiThreadLabel(ALPHA, [{ ...NB_A, name: 'Renamed' }])).toBe('Renamed');
    expect(aiThreadLabel(ALPHA, NOTEBOOKS)).toBe('Alpha');
    expect(aiThreadLabel(ARCHIVED, NOTEBOOKS)).toBe('Gone');
    expect(aiThreadLabel(WORKSPACE, NOTEBOOKS)).toBe('All notebooks');
    expect(aiThreadLabel(meta({ kind: 'unfiled', title: '' }))).toBe('Unfiled');
  });
});

describe('isThreadStreaming', () => {
  it('is true while any message is still streaming', () => {
    const done: AiChatMessage = { role: 'assistant', text: 'a' };
    const pending: AiChatMessage = { role: 'assistant', text: '', streaming: true };
    expect(isThreadStreaming([done, pending])).toBe(true);
    expect(isThreadStreaming([done])).toBe(false);
    expect(isThreadStreaming([])).toBe(false);
  });
});
