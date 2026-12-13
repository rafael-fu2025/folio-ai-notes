import { Note } from './types';

const STORAGE_KEY = 'folio-offline-patch-queue-v1';

export interface QueuedNotePatch {
  noteId: string;
  patch: Partial<Note>;
  queuedAt: number;
}

function readQueue(): QueuedNotePatch[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(items: QueuedNotePatch[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore quota errors
  }
}

export function enqueueNotePatch(noteId: string, patch: Partial<Note>): number {
  const queue = readQueue();
  const existingIdx = queue.findIndex((item) => item.noteId === noteId);
  if (existingIdx >= 0) {
    queue[existingIdx] = {
      noteId,
      patch: { ...queue[existingIdx].patch, ...patch },
      queuedAt: Date.now(),
    };
  } else {
    queue.push({ noteId, patch, queuedAt: Date.now() });
  }
  writeQueue(queue);
  return queue.length;
}

export function getOfflineQueueCount(): number {
  return readQueue().length;
}

export async function flushOfflineQueue(): Promise<{ flushed: number; remaining: number }> {
  const queue = readQueue();
  if (queue.length === 0) return { flushed: 0, remaining: 0 };

  const remaining: QueuedNotePatch[] = [];
  let flushed = 0;

  for (const item of queue) {
    try {
      const res = await fetch(`/api/notes/${item.noteId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: item.patch.title,
          folder: item.patch.folder,
          type: item.patch.type,
          content: item.patch.content,
          tags: item.patch.tags,
          properties: item.patch.properties,
          pinned: item.patch.pinned,
          archived: item.patch.archived,
        }),
      });
      if (res.ok) {
        flushed += 1;
      } else if (res.status >= 400 && res.status < 500) {
        // Drop invalid/deleted note patches so they don't loop forever
      } else {
        remaining.push(item);
      }
    } catch {
      remaining.push(item);
    }
  }

  writeQueue(remaining);
  return { flushed, remaining: remaining.length };
}
