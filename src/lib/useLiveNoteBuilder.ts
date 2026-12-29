'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import {
  composeLiveNoteContent,
  finalizeLiveNoteContent,
} from '@/lib/ai/liveNote';

interface LiveNoteBuilderOptions {
  isRecording: boolean;
  recordingNoteId: string | null;
  /** Effective enable flag (user toggle + AI not busy with another action). */
  enabled: boolean;
  /** Model chosen in the AI chat; live note building uses it when set. */
  model?: string;
  onToast: (message: string) => void;
  /** Called once per recording session before the first streamed write. */
  onBeforeFirstWrite: (noteId: string) => void;
  /** Called after each streamed note update (e.g. to auto-scroll the editor). */
  onContentUpdate?: (noteId: string) => void;
  /** Called once per session after the first non-empty note update. */
  onFirstBuildComplete?: (noteId: string) => void;
  /** Called once after recording stops and the grace window expires. */
  onSessionEnd?: (noteId: string) => void;
}

interface LiveSession {
  noteId: string | null;
  processedCount: number;
  active: boolean;
  stopTimer: ReturnType<typeof setTimeout> | null;
  snapshotted: boolean;
  metaSuggested: boolean;
  failed: boolean;
  cooldownUntil: number;
  consecutiveFailures: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
}

const BUILD_DEBOUNCE_MS = 700;
const FOLLOW_UP_BUILD_MS = 350;
const STOP_GRACE_MS = 6_000;
const MAX_CONSECUTIVE_FAILURES = 3;
const FAILURE_COOLDOWN_MS = 15_000;
const RETRY_BACKOFF_MS = [1_500, 3_500, 7_000];

function retryBackoffMs(failures: number): number {
  return RETRY_BACKOFF_MS[Math.min(Math.max(failures, 1) - 1, RETRY_BACKOFF_MS.length - 1)];
}

/**
 * While live transcription is recording, incrementally build the note in the
 * actual note editor: each new finalized transcript segment schedules a
 * streaming `/api/ai/live-note` call whose Markdown deltas are appended to the
 * note content in real time. Existing typed content is preserved (append-only).
 */
export function useLiveNoteBuilder({
  isRecording,
  recordingNoteId,
  enabled,
  model,
  onToast,
  onBeforeFirstWrite,
  onContentUpdate,
  onFirstBuildComplete,
  onSessionEnd,
}: LiveNoteBuilderOptions): { writing: boolean } {
  const [writing, setWriting] = useState(false);
  const notes = useWorkspaceStore((s) => s.notes);
  // Keep the latest selected model in a ref so a change mid-recording applies
  // to the next build without re-creating the session effect.
  const modelRef = useRef(model);
  modelRef.current = model;

  const callbacksRef = useRef({
    onToast,
    onBeforeFirstWrite,
    onContentUpdate,
    onFirstBuildComplete,
    onSessionEnd,
  });
  callbacksRef.current = {
    onToast,
    onBeforeFirstWrite,
    onContentUpdate,
    onFirstBuildComplete,
    onSessionEnd,
  };

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const mountedRef = useRef(true);
  const wasRecordingRef = useRef(false);
  const sessionRef = useRef<LiveSession>({
    noteId: null,
    processedCount: 0,
    active: false,
    stopTimer: null,
    snapshotted: false,
    metaSuggested: false,
    failed: false,
    cooldownUntil: 0,
    consecutiveFailures: 0,
    retryTimer: null,
  });
  const writingRef = useRef(false);
  const pendingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scheduleBuildRef = useRef<(delayMs?: number) => void>(() => undefined);
  const runBuildRef = useRef<() => Promise<void>>(async () => undefined);

  const countNoteId = recordingNoteId || sessionRef.current.noteId;
  const recordingNote = countNoteId
    ? notes.find((n) => n.id === countNoteId)
    : undefined;
  const transcriptCount = recordingNote?.transcript.length ?? 0;

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleBuild = useCallback(
    (delayMs = BUILD_DEBOUNCE_MS) => {
      if (!mountedRef.current) return;
      clearTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void runBuildRef.current();
      }, delayMs);
    },
    [clearTimer]
  );
  scheduleBuildRef.current = scheduleBuild;

  const markFirstBuildComplete = useCallback((noteId: string) => {
    const session = sessionRef.current;
    if (session.noteId !== noteId || session.metaSuggested) return;
    session.metaSuggested = true;
    callbacksRef.current.onFirstBuildComplete?.(noteId);
  }, []);

  const runBuild = useCallback(async () => {
    if (!mountedRef.current) return;
    if (!enabledRef.current) return;
    const session = sessionRef.current;
    if (!session.active || !session.noteId) return;
    if (session.failed) {
      if (Date.now() < session.cooldownUntil) return;
      // Recover automatically after cooldown so long 30-40 min recordings resume live notes.
      session.failed = false;
      session.consecutiveFailures = 0;
    }
    if (writingRef.current) {
      pendingRef.current = true;
      return;
    }

    const noteId = session.noteId;
    const state = useWorkspaceStore.getState();
    const note = state.notes.find((n) => n.id === noteId);
    if (!note || note.isPrivate) return;
    const currentCount = note.transcript.length;
    if (currentCount <= session.processedCount) return;

    writingRef.current = true;
    pendingRef.current = false;
    const prevProcessedCount = session.processedCount;
    session.processedCount = currentCount;
    setWriting(true);

    const controller = new AbortController();
    abortRef.current = controller;
    const existingContent = note.content;
    let lastWritten = existingContent;
    let accumulated = '';
    let retryScheduled = false;

    const markBuildSuccess = () => {
      session.consecutiveFailures = 0;
      session.failed = false;
      if (session.retryTimer) {
        clearTimeout(session.retryTimer);
        session.retryTimer = null;
      }
    };

    try {
      if (!session.snapshotted) {
        session.snapshotted = true;
        callbacksRef.current.onBeforeFirstWrite(noteId);
      }

      const res = await fetch('/api/ai/live-note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          noteId,
          content: existingContent,
          ...(modelRef.current ? { model: modelRef.current } : {}),
        }),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'Live AI notes failed — check AI settings.');
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('text/event-stream') || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
        if (data.error) throw new Error(data.error);
        accumulated = data.text || '';
        if (finalizeInto(noteId, existingContent, accumulated, lastWritten)) {
          markFirstBuildComplete(noteId);
        }
        markBuildSuccess();
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamError: string | null = null;
      let stoppedForEdit = false;

      const applyFragment = (fragment: string) => {
        accumulated = fragment;
        const current = useWorkspaceStore.getState().notes.find((n) => n.id === noteId);
        if (!current) {
          stoppedForEdit = true;
          controller.abort();
          return;
        }
        // User typed in the editor mid-stream: never overwrite their edit.
        if (current.content !== lastWritten) {
          stoppedForEdit = true;
          controller.abort();
          return;
        }
        const next = composeLiveNoteContent(existingContent, accumulated);
        // Stream tokens locally at 60fps without firing redundant intermediate PATCH saves;
        // the finalized fragment is persisted once cleanly when streaming finishes.
        useWorkspaceStore.getState().setNoteContentLocal(noteId, next);
        lastWritten = next;
        callbacksRef.current.onContentUpdate?.(noteId);
      };

      while (!stoppedForEdit) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          const line = frame.trim();
          if (!line.startsWith('data:')) continue;
          let payload: { type?: string; text?: string; error?: string };
          try {
            payload = JSON.parse(line.slice(5).trim()) as typeof payload;
          } catch {
            continue;
          }
          if (payload.type === 'delta' && payload.text) {
            applyFragment(accumulated + payload.text);
            if (stoppedForEdit) break;
          } else if (payload.type === 'done') {
            if (!accumulated && payload.text) {
              applyFragment(payload.text);
            }
            break;
          } else if (payload.type === 'error') {
            streamError = payload.error || 'Live notes stream was interrupted.';
            break;
          }
        }
      }
      if (stoppedForEdit) return;
      if (streamError) throw new Error(streamError);

      const current = useWorkspaceStore.getState().notes.find((n) => n.id === noteId);
      if (current && current.content === lastWritten) {
        const finalContent = finalizeLiveNoteContent(existingContent, accumulated);
        useWorkspaceStore.getState().updateNote(noteId, { content: finalContent }, true);
        if (finalContent !== current.content) {
          callbacksRef.current.onContentUpdate?.(noteId);
          markFirstBuildComplete(noteId);
        }
      }
      markBuildSuccess();
    } catch (err) {
      const aborted = (err as { name?: string })?.name === 'AbortError';
      if (aborted) return;
      if (!mountedRef.current) return;
      // Roll back so the segments for this failed attempt are retried, not skipped.
      session.processedCount = prevProcessedCount;
      session.consecutiveFailures += 1;
      const message = err instanceof Error && err.message ? err.message : '';
      if (session.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        session.failed = true;
        session.cooldownUntil = Date.now() + FAILURE_COOLDOWN_MS;
        if (session.retryTimer) {
          clearTimeout(session.retryTimer);
          session.retryTimer = null;
        }
        callbacksRef.current.onToast(
          message.startsWith('Live AI notes')
            ? `${message} Will retry shortly.`
            : 'Live AI notes paused briefly — will retry automatically.'
        );
        scheduleBuildRef.current(FAILURE_COOLDOWN_MS);
        session.retryTimer = timerRef.current;
        retryScheduled = true;
      } else {
        if (session.consecutiveFailures === 1) {
          callbacksRef.current.onToast(
            'Live AI notes hit a brief error — retrying automatically...'
          );
        }
        if (session.retryTimer) clearTimeout(session.retryTimer);
        scheduleBuildRef.current(retryBackoffMs(session.consecutiveFailures));
        session.retryTimer = timerRef.current;
        retryScheduled = true;
      }
    } finally {
      abortRef.current = null;
      writingRef.current = false;
      if (mountedRef.current) setWriting(false);
      const latestSession = sessionRef.current;
      const latestNote = useWorkspaceStore
        .getState()
        .notes.find((n) => n.id === noteId);
      const hasMore =
        pendingRef.current ||
        (latestNote?.transcript.length ?? 0) > latestSession.processedCount;
      pendingRef.current = false;
      if (
        mountedRef.current &&
        latestSession.active &&
        latestSession.noteId === noteId &&
        !latestSession.failed &&
        !retryScheduled &&
        hasMore
      ) {
        scheduleBuildRef.current(FOLLOW_UP_BUILD_MS);
      }
    }
  }, [markFirstBuildComplete]);
  runBuildRef.current = runBuild;

  function finalizeInto(
    noteId: string,
    existingContent: string,
    fragment: string,
    lastWritten: string
  ): boolean {
    const current = useWorkspaceStore.getState().notes.find((n) => n.id === noteId);
    if (!current || current.content !== lastWritten) return false;
    const finalContent = finalizeLiveNoteContent(existingContent, fragment);
    if (finalContent === current.content) return false;
    useWorkspaceStore.getState().updateNote(noteId, { content: finalContent }, true);
    callbacksRef.current.onContentUpdate?.(noteId);
    return true;
  }

  // Manage recording session lifecycle (start resets cursor; stop keeps a short
  // grace window so the final flushed transcript segment is still processed).
  useEffect(() => {
    const session = sessionRef.current;
    if (isRecording && recordingNoteId) {
      const justStarted = !wasRecordingRef.current || session.noteId !== recordingNoteId;
      if (session.stopTimer) {
        clearTimeout(session.stopTimer);
        session.stopTimer = null;
      }
      if (justStarted) {
        const note = useWorkspaceStore.getState().notes.find((n) => n.id === recordingNoteId);
        if (session.retryTimer) clearTimeout(session.retryTimer);
        sessionRef.current = {
          noteId: recordingNoteId,
          processedCount: note?.transcript.length ?? 0,
          active: true,
          stopTimer: null,
          snapshotted: false,
          metaSuggested: false,
          failed: false,
          cooldownUntil: 0,
          consecutiveFailures: 0,
          retryTimer: null,
        };
      } else {
        session.active = true;
      }
      wasRecordingRef.current = true;
      return;
    }
    if (!isRecording && session.active) {
      wasRecordingRef.current = false;
      if (!session.stopTimer) {
        session.stopTimer = setTimeout(() => {
          const current = sessionRef.current;
          current.active = false;
          current.stopTimer = null;
          if (current.retryTimer) {
            clearTimeout(current.retryTimer);
            current.retryTimer = null;
          }
          if (current.noteId) callbacksRef.current.onSessionEnd?.(current.noteId);
        }, STOP_GRACE_MS);
      }
    }
  }, [isRecording, recordingNoteId]);

  // Each new transcript segment during (or just after) recording triggers a
  // debounced live-note build.
  useEffect(() => {
    if (!enabled) return;
    const session = sessionRef.current;
    if (!session.active || !session.noteId) return;
    if (session.failed && Date.now() < session.cooldownUntil) return;
    if (transcriptCount <= session.processedCount) return;
    scheduleBuild();
  }, [transcriptCount, enabled, isRecording, scheduleBuild]);

  // Turning live notes off cancels any scheduled build (an in-flight stream is
  // allowed to finish so the note does not end mid-sentence).
  useEffect(() => {
    if (!enabled) {
      clearTimer();
      pendingRef.current = false;
    }
  }, [enabled, clearTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
      abortRef.current?.abort();
      if (sessionRef.current.retryTimer) {
        clearTimeout(sessionRef.current.retryTimer);
        sessionRef.current.retryTimer = null;
      }
      if (sessionRef.current.stopTimer) {
        clearTimeout(sessionRef.current.stopTimer);
        sessionRef.current.stopTimer = null;
      }
    };
  }, [clearTimer]);

  return { writing };
}
