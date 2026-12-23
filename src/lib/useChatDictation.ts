'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildGeminiAudioMessage,
  buildGeminiLiveWsUrl,
  buildGeminiSetupMessage,
  decodeGeminiWsPayload,
  parseGeminiServerMessage,
  parseVocabulary,
} from '@/lib/geminiLive';
import { concatFloat32, resampleTo16k } from '@/lib/useLiveTranscription';
import {
  reconcileDictationFinal,
  reconcileDictationInterim,
} from '@/lib/transcriptDedupe';

export interface UseChatDictationOptions {
  geminiConfigured: boolean;
  geminiModel?: string;
  geminiVocabulary?: string;
  /**
   * Reads the text already committed to the chat input before the current
   * live dictation tail. Used to avoid re-emitting words Gemini repeats at
   * pause boundaries.
   */
  getCommittedText?: () => string;
  /** Live partial hypothesis (replaces the entire interim text). */
  onInterim: (text: string) => void;
  /** Finalized text to append to the chat input. */
  onFinal: (text: string) => void;
  onToast?: (msg: string) => void;
}

export type ChatDictationStatus = 'idle' | 'connecting' | 'listening' | 'stopping' | 'error';

export interface ChatDictationState {
  /** True when Gemini Live is configured by an admin. */
  supported: boolean;
  recording: boolean;
  status: ChatDictationStatus;
  error: string | null;
  /** Rolling history of recent mic loudness (0-100) for the live waveform. */
  audioLevels: number[];
  start: () => Promise<void>;
  stop: () => void;
  toggle: () => void;
}

const TARGET_SAMPLE_RATE = 16000;
const MAX_PENDING_SECONDS = 5;
const GEMINI_SETUP_TIMEOUT_MS = 12000;
const WAVE_BAR_COUNT = 7;
const EMPTY_WAVE_LEVELS = Array.from({ length: WAVE_BAR_COUNT }, () => 0);
const UNAVAILABLE_MESSAGE =
  'Voice input is unavailable until an admin configures a Gemini API key in the Admin Console.';
const DISCONNECTED_TOAST = 'Voice input disconnected. Tap the mic to try again.';

class ChatDictationStartError extends Error {
  kind: 'gemini' | 'mic';
  constructor(kind: 'gemini' | 'mic', message: string) {
    super(message);
    this.name = 'ChatDictationStartError';
    this.kind = kind;
  }
}

export function useChatDictation({
  geminiConfigured,
  geminiModel,
  geminiVocabulary,
  getCommittedText,
  onInterim,
  onFinal,
  onToast,
}: UseChatDictationOptions): ChatDictationState {
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState<ChatDictationStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [audioLevels, setAudioLevels] = useState<number[]>(() => [...EMPTY_WAVE_LEVELS]);
  const audioLevelsRef = useRef<number[]>([...EMPTY_WAVE_LEVELS]);
  const smoothedAudioLevelRef = useRef(0);

  const geminiConfiguredRef = useRef(geminiConfigured);
  const geminiModelRef = useRef(geminiModel);
  const geminiVocabularyRef = useRef(geminiVocabulary);
  const getCommittedTextRef = useRef(getCommittedText);
  const onInterimRef = useRef(onInterim);
  const onFinalRef = useRef(onFinal);
  const onToastRef = useRef(onToast);

  useEffect(() => {
    geminiConfiguredRef.current = geminiConfigured;
    geminiModelRef.current = geminiModel;
    geminiVocabularyRef.current = geminiVocabulary;
    getCommittedTextRef.current = getCommittedText;
    onInterimRef.current = onInterim;
    onFinalRef.current = onFinal;
    onToastRef.current = onToast;
  }, [geminiConfigured, geminiModel, geminiVocabulary, getCommittedText, onInterim, onFinal, onToast]);

  const sessionRef = useRef(0);
  const activeRef = useRef(false);
  const startingRef = useRef(false);
  const stoppedRef = useRef(true);
  const interimRef = useRef('');
  /** Timestamp of the latest interim transcript, used to detect a pause. */
  const lastInterimAtRef = useRef(0);

  const socketRef = useRef<WebSocket | null>(null);
  const geminiReadyRef = useRef(false);
  const pendingChunksRef = useRef<Float32Array[]>([]);
  const pendingSamplesRef = useRef(0);
  const pendingSetupRejectRef = useRef<((err: Error) => void) | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearStopTimer = useCallback(() => {
    if (stopTimerRef.current) {
      clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
  }, []);

  const resetAudioLevels = useCallback(() => {
    smoothedAudioLevelRef.current = 0;
    const zeros = [...EMPTY_WAVE_LEVELS];
    audioLevelsRef.current = zeros;
    setAudioLevels(zeros);
  }, []);

  const cleanupGemini = useCallback(() => {
    geminiReadyRef.current = false;
    pendingChunksRef.current = [];
    pendingSamplesRef.current = 0;
    const rejectPending = pendingSetupRejectRef.current;
    pendingSetupRejectRef.current = null;
    if (rejectPending) rejectPending(new Error('Voice input stopped.'));

    const socket = socketRef.current;
    socketRef.current = null;
    if (socket) {
      try {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close(1000, 'stopped');
        }
      } catch {
        // ignore close errors
      }
    }

    const processor = processorRef.current;
    processorRef.current = null;
    if (processor) {
      try {
        processor.onaudioprocess = null;
        processor.disconnect();
      } catch {
        // ignore
      }
    }

    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      try {
        stream.getTracks().forEach((t) => t.stop());
      } catch {
        // ignore
      }
    }

    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx) {
      try {
        void ctx.close().catch(() => {});
      } catch {
        // ignore
      }
    }
  }, []);

  const endSession = useCallback(
    (opts?: { error?: string; toast?: string; nextStatus?: ChatDictationStatus }) => {
      clearStopTimer();
      resetAudioLevels();
      sessionRef.current += 1;
      stoppedRef.current = true;
      activeRef.current = false;
      startingRef.current = false;
      cleanupGemini();

      const pending = interimRef.current.trim();
      interimRef.current = '';
      lastInterimAtRef.current = 0;
      onInterimRef.current('');
      if (pending) {
        const committed = getCommittedTextRef.current?.() ?? '';
        const { commit } = reconcileDictationFinal(committed, '', pending);
        if (commit) onFinalRef.current(commit);
      }

      setRecording(false);
      if (opts?.error) {
        setError(opts.error);
        setStatus('error');
      } else {
        setError(null);
        setStatus(opts?.nextStatus ?? 'idle');
      }
      if (opts?.toast) onToastRef.current?.(opts.toast);
    },
    [cleanupGemini, clearStopTimer, resetAudioLevels]
  );

  const startGemini = useCallback(
    async (session: number): Promise<void> => {
      const tokenRes = await fetch('/api/transcribe/gemini-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: '{}',
      });
      const tokenData = (await tokenRes.json().catch(() => ({}))) as {
        token?: string;
        model?: string;
        vocabulary?: string;
        error?: string;
      };
      if (session !== sessionRef.current || stoppedRef.current) return;
      if (!tokenRes.ok || !tokenData.token) {
        throw new ChatDictationStartError(
          'gemini',
          tokenData.error || 'Could not start Gemini Live voice input.'
        );
      }

      const model = tokenData.model || geminiModelRef.current || 'gemini-transcribe-live-1';
      const vocabulary = parseVocabulary(tokenData.vocabulary ?? geminiVocabularyRef.current);

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        throw new ChatDictationStartError(
          'mic',
          'Microphone capture is not available in this browser.'
        );
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        const message =
          name === 'NotAllowedError' || name === 'SecurityError'
            ? 'Microphone permission denied. Allow microphone access in your browser.'
            : name === 'NotFoundError'
            ? 'No microphone was found.'
            : 'Could not access the microphone.';
        throw new ChatDictationStartError('mic', message);
      }
      if (session !== sessionRef.current || stoppedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;

      let audioCtx: AudioContext;
      try {
        audioCtx = new AudioContext();
        if (audioCtx.state === 'suspended') await audioCtx.resume();
      } catch {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        throw new ChatDictationStartError('mic', 'Could not initialize audio capture.');
      }
      if (session !== sessionRef.current || stoppedRef.current) {
        try {
          void audioCtx.close().catch(() => {});
        } catch {
          // ignore
        }
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        return;
      }
      audioCtxRef.current = audioCtx;

      const socket = new WebSocket(buildGeminiLiveWsUrl(tokenData.token));
      socket.binaryType = 'arraybuffer';
      socketRef.current = socket;
      geminiReadyRef.current = false;
      pendingChunksRef.current = [];
      pendingSamplesRef.current = 0;

      const sendAudioFrame = (pcm16k: Float32Array) => {
        if (socketRef.current !== socket) return;
        if (socket.readyState !== WebSocket.OPEN) return;
        try {
          socket.send(JSON.stringify(buildGeminiAudioMessage(pcm16k)));
        } catch {
          // ignore send failures; onclose handles the disconnect
        }
      };

      let setupSettled = false;
      let setupTimer: ReturnType<typeof setTimeout> | null = null;
      let resolveSetup: () => void = () => {};
      let rejectSetup: (err: Error) => void = () => {};
      const setupPromise = new Promise<void>((resolve, reject) => {
        resolveSetup = resolve;
        rejectSetup = reject;
      });
      const settleSetup = (ok: boolean, err?: Error) => {
        if (setupSettled) return;
        setupSettled = true;
        pendingSetupRejectRef.current = null;
        if (setupTimer) {
          clearTimeout(setupTimer);
          setupTimer = null;
        }
        if (ok) resolveSetup();
        else rejectSetup(err || new Error('Gemini Live connection failed.'));
      };
      pendingSetupRejectRef.current = (err: Error) => settleSetup(false, err);
      setupTimer = setTimeout(() => {
        settleSetup(false, new Error('Gemini Live connection timed out.'));
      }, GEMINI_SETUP_TIMEOUT_MS);

      socket.onopen = () => {
        if (session !== sessionRef.current) return;
        try {
          socket.send(
            JSON.stringify(buildGeminiSetupMessage({ model, customVocabulary: vocabulary }))
          );
        } catch {
          settleSetup(false, new Error('Could not initialize Gemini Live session.'));
        }
      };

      socket.onmessage = async (ev) => {
        if (session !== sessionRef.current) return;
        const raw = await decodeGeminiWsPayload(ev.data);
        if (!raw || session !== sessionRef.current) return;
        const parsed = parseGeminiServerMessage(raw);

        if (parsed.kind === 'setup_complete') {
          if (setupSettled) return;
          geminiReadyRef.current = true;
          const pending = pendingChunksRef.current;
          pendingChunksRef.current = [];
          pendingSamplesRef.current = 0;
          if (pending.length > 0) {
            const merged = concatFloat32(pending);
            if (merged.length > 0) sendAudioFrame(merged);
          }
          settleSetup(true);
          return;
        }
        if (!geminiReadyRef.current) {
          if (parsed.kind === 'error') {
            settleSetup(false, new Error(parsed.error || 'Gemini Live setup failed.'));
          }
          return;
        }
        const committedText = () => getCommittedTextRef.current?.() ?? '';

        // Commit whatever live hypothesis is pending, keeping only words that
        // were not already written to the input.
        const commitPending = () => {
          const pending = interimRef.current.trim();
          interimRef.current = '';
          lastInterimAtRef.current = 0;
          onInterimRef.current('');
          if (!pending) return;
          const { commit } = reconcileDictationFinal(committedText(), '', pending);
          if (commit) onFinalRef.current(commit);
        };

        if (parsed.kind === 'interim_transcript' && parsed.text) {
          const text = parsed.text.trim();
          if (!text) return;
          const now = Date.now();
          const elapsed = lastInterimAtRef.current > 0 ? now - lastInterimAtRef.current : 0;
          const prev = interimRef.current;
          const { commit, pending } = reconcileDictationInterim(
            prev,
            text,
            elapsed,
            committedText()
          );
          lastInterimAtRef.current = now;
          if (commit) {
            // The hypothesis restarted after a pause without a final event:
            // keep the previous sentence and start a new tail for this one.
            interimRef.current = pending;
            onFinalRef.current(commit);
            onInterimRef.current(pending);
          } else {
            // Keep a non-empty preview when the incoming hypothesis was only a
            // repeated tail of already-shown words.
            const next = pending || prev;
            interimRef.current = next;
            onInterimRef.current(next);
          }
          if (parsed.endOfTurn) commitPending();
          return;
        }
        if (parsed.kind === 'final_transcript' && parsed.text) {
          const text = parsed.text.trim();
          const pending = interimRef.current;
          interimRef.current = '';
          lastInterimAtRef.current = 0;
          onInterimRef.current('');
          if (text) {
            const { commit } = reconcileDictationFinal(committedText(), pending, text);
            if (commit) onFinalRef.current(commit);
          }
          return;
        }
        if (parsed.kind === 'activity_end' || parsed.kind === 'turn_complete') {
          // A pause boundary: commit the live hypothesis now. If the final
          // transcript arrives afterwards, the dedupe check makes it a no-op.
          commitPending();
          return;
        }
        if (parsed.kind === 'activity_start') {
          // A new utterance started while a previous hypothesis is still open.
          commitPending();
          return;
        }
        if (parsed.kind === 'go_away') {
          endSession();
          return;
        }
        if (parsed.kind === 'error') {
          console.error('[chat-dictation] Gemini Live error:', parsed.error);
          endSession({ error: 'Voice input disconnected.', toast: DISCONNECTED_TOAST });
        }
      };

      socket.onerror = () => {
        if (session !== sessionRef.current) return;
        if (!setupSettled) settleSetup(false, new Error('Gemini Live connection failed.'));
      };

      socket.onclose = () => {
        if (session !== sessionRef.current) return;
        geminiReadyRef.current = false;
        if (!setupSettled) {
          settleSetup(false, new Error('Gemini Live connection closed.'));
          return;
        }
        if (stoppedRef.current) return;
        endSession({ error: 'Voice input disconnected.', toast: DISCONNECTED_TOAST });
      };

      // Continuous PCM capture -> 16 kHz -> Gemini realtimeInput frames.
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);
      const silentSink = audioCtx.createGain();
      silentSink.gain.value = 0;
      const nativeRate = audioCtx.sampleRate;
      processor.onaudioprocess = (ev) => {
        if (session !== sessionRef.current) return;
        const input = ev.inputBuffer.getChannelData(0);

        // Publish actual mic loudness so the composer waveform reacts to the
        // user's voice instead of animating statically.
        let sumSquares = 0;
        for (let i = 0; i < input.length; i++) {
          sumSquares += input[i] * input[i];
        }
        const rms = Math.sqrt(sumSquares / Math.max(1, input.length));
        const target = Math.min(100, Math.round(rms * 500));
        const prevLevel = smoothedAudioLevelRef.current;
        let nextLevel =
          prevLevel === 0 ? target : Math.round(prevLevel * 0.55 + target * 0.45);
        if (nextLevel < 2) nextLevel = 0;
        smoothedAudioLevelRef.current = nextLevel;
        const prevLevels = audioLevelsRef.current;
        if (nextLevel !== 0 || prevLevels.some((v) => v !== 0)) {
          const nextLevels = [...prevLevels.slice(1), nextLevel];
          audioLevelsRef.current = nextLevels;
          setAudioLevels(nextLevels);
        }

        const pcm16k = resampleTo16k(input, nativeRate);
        if (geminiReadyRef.current) {
          sendAudioFrame(pcm16k);
        } else {
          pendingChunksRef.current.push(pcm16k);
          pendingSamplesRef.current += pcm16k.length;
          while (
            pendingSamplesRef.current > TARGET_SAMPLE_RATE * MAX_PENDING_SECONDS &&
            pendingChunksRef.current.length > 0
          ) {
            const dropped = pendingChunksRef.current.shift();
            pendingSamplesRef.current -= dropped?.length ?? 0;
          }
        }
      };
      audioCtx.createMediaStreamSource(stream).connect(processor);
      processor.connect(silentSink);
      silentSink.connect(audioCtx.destination);
      processorRef.current = processor;

      try {
        await setupPromise;
      } catch (err) {
        if (session === sessionRef.current) cleanupGemini();
        throw err;
      }
      if (session !== sessionRef.current || stoppedRef.current) return;

      activeRef.current = true;
      setRecording(true);
      setStatus('listening');
    },
    [cleanupGemini, endSession]
  );

  const start = useCallback(async () => {
    if (startingRef.current || activeRef.current) return;
    clearStopTimer();
    resetAudioLevels();
    startingRef.current = true;
    stoppedRef.current = false;
    const session = ++sessionRef.current;
    interimRef.current = '';
    setError(null);
    setRecording(true);
    setStatus('connecting');

    try {
      if (!geminiConfiguredRef.current) {
        endSession({ error: UNAVAILABLE_MESSAGE, toast: UNAVAILABLE_MESSAGE });
        return;
      }
      try {
        await startGemini(session);
      } catch (err) {
        if (session !== sessionRef.current || stoppedRef.current) return;
        cleanupGemini();
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Could not start Gemini Live voice input.';
        endSession({ error: message, toast: message });
      }
    } finally {
      startingRef.current = false;
    }
  }, [cleanupGemini, clearStopTimer, endSession, resetAudioLevels, startGemini]);

  const stop = useCallback(() => {
    if (!recording || status === 'stopping') return;
    // Stop capture immediately, but keep a brief "stopping" state so the UI
    // can show that dictation is finishing instead of snapping to idle.
    endSession({ nextStatus: 'stopping' });
    stopTimerRef.current = setTimeout(() => {
      stopTimerRef.current = null;
      setStatus((curr) => (curr === 'stopping' ? 'idle' : curr));
    }, 650);
  }, [endSession, recording, status]);

  const toggle = useCallback(() => {
    if (status === 'stopping') return;
    if (recording) stop();
    else void start();
  }, [recording, start, status, stop]);

  useEffect(() => {
    return () => {
      clearStopTimer();
      sessionRef.current += 1;
      stoppedRef.current = true;
      activeRef.current = false;
      startingRef.current = false;
      cleanupGemini();
    };
  }, [cleanupGemini, clearStopTimer]);

  return {
    supported: geminiConfigured,
    recording,
    status,
    error,
    audioLevels,
    start,
    stop,
    toggle,
  };
}
