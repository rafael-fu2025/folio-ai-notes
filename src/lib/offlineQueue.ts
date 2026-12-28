import { Note } from './types';

const STORAGE_KEY = 'folio-offline-patch-queue-v1';

export interface QueuedNotePatch {
  type: 'patch';
  noteId: string;
  patch: Partial<Note>;
  queuedAt: number;
}

export interface QueuedTranscriptSegment {
  speaker: string;
  time?: string;
  startMs?: number;
  endMs?: number;
  text: string;
}

export interface QueuedTranscriptAppend {
  type: 'transcript';
  noteId: string;
  segments: QueuedTranscriptSegment[];
  queuedAt: number;
}

export type QueuedItem = QueuedNotePatch | QueuedTranscriptAppend;

const FALLBACK_CLIENT_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `folio-${Math.random().toString(36).slice(2)}-${Date.now()}`;

function normalizeTranscriptSegments(raw: unknown): QueuedTranscriptSegment[] {
  if (!Array.isArray(raw)) return [];
  const out: QueuedTranscriptSegment[] = [];
  for (const seg of raw) {
    if (!seg || typeof seg !== 'object') continue;
    const s = seg as Record<string, unknown>;
    if (typeof s.text !== 'string' || !s.text.trim()) continue;
    const normalized: QueuedTranscriptSegment = {
      speaker: typeof s.speaker === 'string' && s.speaker.trim() ? s.speaker : 'Speaker',
      text: s.text,
    };
    if (typeof s.time === 'string') normalized.time = s.time;
    if (typeof s.startMs === 'number' && Number.isFinite(s.startMs)) normalized.startMs = s.startMs;
    if (typeof s.endMs === 'number' && Number.isFinite(s.endMs)) normalized.endMs = s.endMs;
    out.push(normalized);
  }
  return out;
}

function normalizeItem(raw: unknown): QueuedItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const noteId = typeof item.noteId === 'string' ? item.noteId : null;
  if (!noteId) return null;

  if (item.type === 'transcript') {
    const segments = normalizeTranscriptSegments(item.segments);
    if (segments.length === 0) return null;
    return {
      type: 'transcript',
      noteId,
      segments,
      queuedAt: typeof item.queuedAt === 'number' ? item.queuedAt : Date.now(),
    };
  }

  // Legacy v1 entries were stored without a `type` field: { noteId, patch, queuedAt }
  if (item.patch && typeof item.patch === 'object') {
    return {
      type: 'patch',
      noteId,
      patch: item.patch as Partial<Note>,
      queuedAt: typeof item.queuedAt === 'number' ? item.queuedAt : Date.now(),
    };
  }

  return null;
}

function getStorage(storageOverride?: Storage): Storage | null {
  if (storageOverride) return storageOverride;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  if (typeof globalThis !== 'undefined' && (globalThis as { localStorage?: Storage }).localStorage) {
    return (globalThis as { localStorage: Storage }).localStorage;
  }
  return null;
}

function readQueue(storageOverride?: Storage): QueuedItem[] {
  const storage = getStorage(storageOverride);
  if (!storage) return [];
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeItem).filter((item): item is QueuedItem => item !== null);
  } catch {
    return [];
  }
}

function writeQueue(items: QueuedItem[], storageOverride?: Storage) {
  const storage = getStorage(storageOverride);
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore quota errors
  }
}

function itemKey(item: QueuedItem): string {
  return `${item.type}:${item.noteId}:${item.queuedAt}`;
}

export function enqueueNotePatch(noteId: string, patch: Partial<Note>): number {
  const queue = readQueue();
  const existingIdx = queue.findIndex(
    (item) => item.type === 'patch' && item.noteId === noteId
  );
  if (existingIdx >= 0) {
    const existing = queue[existingIdx] as QueuedNotePatch;
    queue[existingIdx] = {
      type: 'patch',
      noteId,
      patch: { ...existing.patch, ...patch },
      queuedAt: Date.now(),
    };
  } else {
    queue.push({ type: 'patch', noteId, patch, queuedAt: Date.now() });
  }
  writeQueue(queue);
  return queue.length;
}

export function enqueueTranscriptSegments(
  noteId: string,
  segments: QueuedTranscriptSegment[]
): number {
  const clean = normalizeTranscriptSegments(segments);
  if (clean.length === 0) return readQueue().length;
  const queue = readQueue();
  const existingIdx = queue.findIndex(
    (item) => item.type === 'transcript' && item.noteId === noteId
  );
  if (existingIdx >= 0) {
    const existing = queue[existingIdx] as QueuedTranscriptAppend;
    queue[existingIdx] = {
      type: 'transcript',
      noteId,
      segments: [...existing.segments, ...clean],
      queuedAt: Date.now(),
    };
  } else {
    queue.push({ type: 'transcript', noteId, segments: clean, queuedAt: Date.now() });
  }
  writeQueue(queue);
  return queue.length;
}

export function getQueuedNoteIds(): string[] {
  const ids = new Set<string>();
  for (const item of readQueue()) ids.add(item.noteId);
  return Array.from(ids);
}

export function getOfflineQueueCount(): number {
  return readQueue().length;
}

/**
 * Rewrite `patch.folder` (and optional `notebookId`) on queued note patches
 * when a notebook is renamed or deleted, preserving all queued note content
 * and metadata edits intact. Returns the number of rewritten entries.
 */
export function rewriteQueuedNoteFolder(
  oldFolder: string,
  newFolder: string,
  opts?: {
    noteIds?: ReadonlySet<string>;
    notebookId?: string | null;
    storage?: Storage;
  }
): number {
  const queue = readQueue(opts?.storage);
  if (queue.length === 0) return 0;

  let updated = 0;
  const next = queue.map((item) => {
    if (item.type !== 'patch') return item;
    if (opts?.noteIds && !opts.noteIds.has(item.noteId)) {
      return item;
    }
    const matches = opts?.noteIds
      ? item.patch.folder === oldFolder || item.patch.folder === undefined
      : item.patch.folder === oldFolder;
    if (!matches) return item;
    updated += 1;
    return {
      ...item,
      patch: {
        ...item.patch,
        folder: newFolder,
        ...(opts?.notebookId !== undefined ? { notebookId: opts.notebookId } : {}),
      },
    };
  });

  if (updated > 0) {
    writeQueue(next, opts?.storage);
  }
  return updated;
}

/**
 * Whether a queued item that received `status` should be dropped permanently.
 * Only invalid/missing-resource statuses are dropped; auth, timeout, conflict,
 * rate-limit and server errors are retained for a later retry.
 */
export function shouldDropQueuedStatus(status: number): boolean {
  return (
    status === 400 ||
    status === 404 ||
    status === 413 ||
    status === 415 ||
    status === 422
  );
}

export async function flushOfflineQueue(
  clientId?: string
): Promise<{ flushed: number; remaining: number }> {
  const snapshot = readQueue();
  if (snapshot.length === 0) return { flushed: 0, remaining: 0 };

  const cid = clientId || FALLBACK_CLIENT_ID;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-folio-client-id': cid,
  };

  // Note patches are applied before transcript appends.
  const ordered: QueuedItem[] = [
    ...snapshot.filter((item): item is QueuedNotePatch => item.type === 'patch'),
    ...snapshot.filter((item): item is QueuedTranscriptAppend => item.type === 'transcript'),
  ];

  let flushed = 0;
  const failedKeys = new Set<string>();

  for (const item of ordered) {
    try {
      let res: Response;
      if (item.type === 'patch') {
        const p = item.patch;
        res = await fetch(`/api/notes/${item.noteId}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            title: p.title,
            folder: p.folder,
            type: p.type,
            content: p.content,
            tags: p.tags,
            properties: p.properties,
            pinned: p.pinned,
            archived: p.archived,
            isPrivate: p.isPrivate,
          }),
        });
      } else {
        res = await fetch(`/api/notes/${item.noteId}/transcript`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ segments: item.segments }),
        });
      }

      if (res.ok) {
        flushed += 1;
      } else if (shouldDropQueuedStatus(res.status)) {
        // Drop invalid/deleted entries so they don't loop forever.
      } else {
        failedKeys.add(itemKey(item));
      }
    } catch {
      failedKeys.add(itemKey(item));
    }
  }

  // Keep failed items, but do not retain stale copies that were superseded by
  // newer queue entries created while this flush was in flight.
  const snapshotKeys = new Set(snapshot.map(itemKey));
  const latest = readQueue();
  const newerEntries = latest.filter((item) => !snapshotKeys.has(itemKey(item)));
  const newerTargets = new Set(newerEntries.map((item) => `${item.type}:${item.noteId}`));
  const failed = snapshot
    .filter((item) => failedKeys.has(itemKey(item)))
    .filter((item) => !newerTargets.has(`${item.type}:${item.noteId}`));

  const remaining = [...failed, ...newerEntries];
  writeQueue(remaining);
  return { flushed, remaining: remaining.length };
}
