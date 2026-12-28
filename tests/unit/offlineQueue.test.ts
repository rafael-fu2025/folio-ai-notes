import { describe, expect, it } from 'vitest';
import { shouldDropQueuedStatus } from '@/lib/offlineQueue';

describe('shouldDropQueuedStatus', () => {
  it('drops permanent invalid/missing statuses', () => {
    for (const status of [400, 404, 413, 415, 422]) {
      expect(shouldDropQueuedStatus(status)).toBe(true);
    }
  });

  it('retains auth, timeout, conflict, rate-limit and server errors', () => {
    for (const status of [401, 403, 408, 409, 429, 500, 502, 503]) {
      expect(shouldDropQueuedStatus(status)).toBe(false);
    }
  });
});

describe('rewriteQueuedNoteFolder', () => {
  function createMemoryStorage(): Storage {
    const map = new Map<string, string>();
    return {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (k: string) => map.get(k) ?? null,
      key: (i: number) => Array.from(map.keys())[i] ?? null,
      removeItem: (k: string) => {
        map.delete(k);
      },
      setItem: (k: string, v: string) => {
        map.set(k, String(v));
      },
    };
  }

  it('rewrites folder on queued patches without losing content/title edits', async () => {
    const { rewriteQueuedNoteFolder } = await import('@/lib/offlineQueue');
    const storage = createMemoryStorage();
    storage.setItem(
      'folio-offline-patch-queue-v1',
      JSON.stringify([
        {
          type: 'patch',
          noteId: 'n1',
          patch: { content: 'unsaved body text', title: 'My title', folder: 'Work' },
          queuedAt: 1,
        },
        {
          type: 'patch',
          noteId: 'n2',
          patch: { content: 'other note body', folder: 'Personal' },
          queuedAt: 2,
        },
        { type: 'transcript', noteId: 'n1', segments: [{ speaker: 'Me', text: 'hi' }], queuedAt: 3 },
      ])
    );

    const updated = rewriteQueuedNoteFolder('Work', 'Career', { storage });
    expect(updated).toBe(1);

    const saved = JSON.parse(storage.getItem('folio-offline-patch-queue-v1') || '[]');
    expect(saved).toHaveLength(3);
    expect(saved[0].patch).toEqual({
      content: 'unsaved body text',
      title: 'My title',
      folder: 'Career',
    });
    expect(saved[1].patch.folder).toBe('Personal');
    expect(saved[2].type).toBe('transcript');
  });

  it('rewrites folder to Unfiled for specific noteIds when a notebook is deleted', async () => {
    const { rewriteQueuedNoteFolder } = await import('@/lib/offlineQueue');
    const storage = createMemoryStorage();
    storage.setItem(
      'folio-offline-patch-queue-v1',
      JSON.stringify([
        { type: 'patch', noteId: 'n1', patch: { content: 'body', folder: 'Work' }, queuedAt: 1 },
        { type: 'patch', noteId: 'n2', patch: { content: 'body2', folder: 'Other' }, queuedAt: 2 },
      ])
    );
    rewriteQueuedNoteFolder('Work', 'Unfiled', {
      noteIds: new Set(['n1']),
      notebookId: null,
      storage,
    });
    const saved = JSON.parse(storage.getItem('folio-offline-patch-queue-v1') || '[]');
    expect(saved[0].patch.folder).toBe('Unfiled');
    expect(saved[0].patch.content).toBe('body');
    expect(saved[1].patch.folder).toBe('Other');
  });
});
