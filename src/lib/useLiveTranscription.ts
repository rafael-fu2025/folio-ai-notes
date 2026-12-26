'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { TranscriptSegment } from '@/lib/types';
import { enqueueTranscriptSegments } from '@/lib/offlineQueue';
import { FOLIO_CLIENT_ID } from '@/store/useWorkspaceStore';
import {
  buildGeminiAudioMessage,
  buildGeminiLiveWsUrl,
  buildGeminiSetupMessage,
  decodeGeminiWsPayload,
  parseGeminiServerMessage,
  parseVocabulary,
} from '@/lib/geminiLive';
import {
  createSpeechActivityState,
  resetSpeechActivity,
  updateSpeechActivity,
  type SpeechActivityState,
} from '@/lib/speechActivity';
import {
  collapseRepeatedPhrases,
  compareTranscriptUpdate,
  deriveGeminiInterimDisplay,
  shouldSkipDuplicateTranscript,
  TRANSCRIPT_DUPLICATE_WINDOW_MS,
} from '@/lib/transcriptDedupe';
import {
  classifyGeminiClose,
  computeReconnectDelay,
  ERROR_ESCALATION_ATTEMPTS,
  GEMINI_SETUP_TIMEOUT_MS,
  HEALTHY_UPTIME_RESET_MS,
  isRetryableTokenStatus,
  nextGoAwayDelayMs,
  parseRetryAfterMs,
  PcmRingBuffer,
} from '@/lib/geminiReconnect';

export type AudioSourceMode = 'mic' | 'meeting';
export type GeminiSessionStatus = 'idle' | 'connecting' | 'ready' | 'reconnecting' | 'error';

const TARGET_SAMPLE_RATE = 16000;

function micAudioConstraints(noiseCleanup: boolean): MediaTrackConstraints {
  return noiseCleanup
    ? { noiseSuppression: true, echoCancellation: true, autoGainControl: true }
    : { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
}

function cleanFillerWords(input: string): string {
  const cleaned = input
    .replace(/\b(um+|uh+|erm+|hmm+)\b[,.]?\s*/gi, '')
    .replace(/\b(you know|i mean)\b[,.]?\s*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function resampleTo16k(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === TARGET_SAMPLE_RATE) {
    return new Float32Array(input);
  }
  const ratio = fromRate / TARGET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[idx] ?? 0;
    const s1 = input[Math.min(idx + 1, input.length - 1)] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

export function concatFloat32(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

interface Options {
  noteId: string | null;
  speakerLabel?: string;
  /** Whether the admin has configured a Gemini API key for Gemini Live. */
  geminiConfigured?: boolean;
  /** Gemini Live model id configured in the Admin Console. */
  geminiModel?: string;
  /** Custom vocabulary (comma/newline separated) for Gemini Live transcription. */
  geminiVocabulary?: string;
  /** Whether the active note is privacy-locked (blocks starting live transcription). */
  isPrivate?: boolean;
  onSegmentsSaved: (noteId: string, segments: TranscriptSegment[]) => void;
  onToast: (msg: string) => void;
}

/**
 * Live transcription hook powered solely by Gemini Live
 * (`gemini-transcribe-live-1` over a constrained WebSocket). The model, API
 * keys and vocabulary are configured by admins in the Admin Console; the
 * browser only receives a short-lived ephemeral token from our server route.
 */
export function useLiveTranscription({
  noteId,
  speakerLabel = 'You',
  geminiConfigured = false,
  geminiModel = 'gemini-transcribe-live-1',
  geminiVocabulary = '',
  isPrivate = false,
  onSegmentsSaved,
  onToast,
}: Options) {
  const [geminiStatus, setGeminiStatus] = useState<GeminiSessionStatus>('idle');
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordingNoteId, setRecordingNoteId] = useState<string | null>(null);
  const [mode, setMode] = useState<'speech' | 'audio' | null>(null);
  const [audioSource, setAudioSource] = useState<AudioSourceMode>('mic');
  const [stripFillers, setStripFillers] = useState<boolean>(true);
  const [noiseCleanup, setNoiseCleanupState] = useState<boolean>(true);
  const [interimText, setInterimText] = useState('');
  const interimTextRef = useRef('');
  useEffect(() => {
    interimTextRef.current = interimText;
  }, [interimText]);
  const [speaking, setSpeaking] = useState(false);
  const speechActivityRef = useRef<SpeechActivityState>(createSpeechActivityState());
  const smoothedLevelRef = useRef(0);
  const lastSpeakingPublishedRef = useRef(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);

  /**
   * Publish a stable speaking indicator + smoothed audio level from a raw RMS
   * frame. Hysteresis + hold live in updateSpeechActivity; the level uses an
   * exponential moving average so the meter does not twitch between frames.
   */
  const publishAudioActivity = useCallback((rms: number, threshold: number, now: number) => {
    const activity = speechActivityRef.current;
    const nextSpeaking = updateSpeechActivity(activity, rms, now, threshold);
    if (nextSpeaking !== lastSpeakingPublishedRef.current) {
      lastSpeakingPublishedRef.current = nextSpeaking;
      setSpeaking(nextSpeaking);
    }
    const target = Math.min(100, Math.round(rms * 500));
    const prev = smoothedLevelRef.current;
    const next = prev === 0 ? target : Math.round(prev * 0.72 + target * 0.28);
    smoothedLevelRef.current = next;
    setAudioLevel(next);
  }, []);

  /** Reset speaking + meter state (call when recording starts or stops). */
  const resetAudioActivity = useCallback(() => {
    resetSpeechActivity(speechActivityRef.current);
    smoothedLevelRef.current = 0;
    lastSpeakingPublishedRef.current = false;
    setSpeaking(false);
    setAudioLevel(0);
  }, []);

  // Gemini Live WebSocket state
  const geminiSocketRef = useRef<WebSocket | null>(null);
  const geminiReadyRef = useRef(false);
  const geminiInterimActiveRef = useRef(false);
  const geminiTurnTextRef = useRef('');
  const geminiTurnStartRef = useRef(0);
  /** Text already committed to the note for the current Gemini turn. */
  const geminiCommittedRef = useRef('');
  const geminiPendingBufferRef = useRef<PcmRingBuffer>(new PcmRingBuffer());
  const geminiReconnectAttemptsRef = useRef(0);
  const geminiReconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const geminiSetupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const geminiHealthyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const geminiGoAwayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const geminiErrorWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectionEpochRef = useRef(0);
  const lastKeyIdRef = useRef<string | null>(null);
  const avoidKeyIdRef = useRef<string | null>(null);
  const disconnectedToastShownRef = useRef(false);
  const connectSocketRef = useRef<
    ((opts: { isReconnect: boolean; avoidKeyId?: string | null }) => void) | null
  >(null);
  const geminiConfiguredRef = useRef(geminiConfigured);
  const geminiModelRef = useRef(geminiModel);
  const geminiVocabularyRef = useRef(geminiVocabulary);
  const isPrivateRef = useRef(Boolean(isPrivate));
  const streamsRef = useRef<MediaStream[]>([]);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeNoteIdRef = useRef<string | null>(noteId);
  const recordingNoteIdRef = useRef<string | null>(null);
  const shouldKeepRecordingRef = useRef(false);
  const speakerRef = useRef<string>(speakerLabel);
  const stripFillersRef = useRef<boolean>(stripFillers);
  // Recent saved segments per note (text + timestamp) used to reject duplicates.
  const lastSavedByNoteRef = useRef<Map<string, Array<{ text: string; at: number }>>>(new Map());
  const offlineNoticeShownRef = useRef(false);

  useEffect(() => {
    activeNoteIdRef.current = noteId;
  }, [noteId]);

  useEffect(() => {
    geminiConfiguredRef.current = geminiConfigured;
    geminiModelRef.current = geminiModel;
    geminiVocabularyRef.current = geminiVocabulary;
  }, [geminiConfigured, geminiModel, geminiVocabulary]);

  useEffect(() => {
    isPrivateRef.current = Boolean(isPrivate);
  }, [isPrivate]);

  useEffect(() => {
    speakerRef.current = speakerLabel || 'You';
  }, [speakerLabel]);

  useEffect(() => {
    stripFillersRef.current = stripFillers;
  }, [stripFillers]);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    resetAudioActivity();
  }, [resetAudioActivity]);

  const persistSegment = useCallback(
    async (targetNoteId: string, text: string, startMs: number): Promise<boolean> => {
      const rawProcessed = stripFillersRef.current ? cleanFillerWords(text) : text.trim();
      // Collapse "see the see the see the" stutters produced when speaking fast.
      const processed = collapseRepeatedPhrases(rawProcessed);
      if (!processed) return false;
      const now = Date.now();
      const recent = (lastSavedByNoteRef.current.get(targetNoteId) || []).filter(
        (entry) => now - entry.at <= TRANSCRIPT_DUPLICATE_WINDOW_MS
      );
      // Skip near-duplicate or already-included text (cumulative stream repeats).
      for (const entry of recent) {
        if (shouldSkipDuplicateTranscript(entry.text, processed, now - entry.at)) {
          return true;
        }
      }
      recent.push({ text: processed, at: now });
      lastSavedByNoteRef.current.set(targetNoteId, recent.slice(-8));

      const speaker = speakerRef.current || 'You';
      const segment = { speaker, startMs, text: processed };

      const queueOffline = () => {
        enqueueTranscriptSegments(targetNoteId, [segment]);
        // Show the turn immediately; workspace sync will replace it with the
        // canonical server copy once the offline queue flushes.
        const totalSec = Math.max(0, Math.floor(startMs / 1000));
        const time = `${String(Math.floor(totalSec / 60)).padStart(2, '0')}:${String(
          totalSec % 60
        ).padStart(2, '0')}`;
        onSegmentsSaved(targetNoteId, [
          { speaker, time, startMs, text: processed },
        ]);
        if (!offlineNoticeShownRef.current) {
          offlineNoticeShownRef.current = true;
          onToast('Transcript saved offline — turns will sync when back online.');
        }
      };

      try {
        const res = await fetch(`/api/notes/${targetNoteId}/transcript`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-folio-client-id': FOLIO_CLIENT_ID,
          },
          body: JSON.stringify({ segments: [segment] }),
        });
        if (!res.ok) {
          if (res.status === 408 || res.status === 429 || res.status >= 500) {
            queueOffline();
          } else {
            console.warn(
              `[folio] Transcript save rejected (HTTP ${res.status}) for note ${targetNoteId}`
            );
          }
          return false;
        }
        offlineNoticeShownRef.current = false;
        const data = (await res.json()) as { segments?: TranscriptSegment[] };
        if (data.segments && data.segments.length > 0) {
          onSegmentsSaved(targetNoteId, data.segments);
        }
        return true;
      } catch {
        queueOffline();
        return false;
      }
    },
    [onSegmentsSaved, onToast]
  );

  const cleanupStreams = useCallback(() => {
    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
    }
    for (const s of streamsRef.current) {
      s.getTracks().forEach((t) => t.stop());
    }
    streamsRef.current = [];
    micStreamRef.current = null;
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }, []);

  const clearGeminiTimers = useCallback(() => {
    if (geminiReconnectTimerRef.current) {
      clearTimeout(geminiReconnectTimerRef.current);
      geminiReconnectTimerRef.current = null;
    }
    if (geminiSetupTimerRef.current) {
      clearTimeout(geminiSetupTimerRef.current);
      geminiSetupTimerRef.current = null;
    }
    if (geminiHealthyTimerRef.current) {
      clearTimeout(geminiHealthyTimerRef.current);
      geminiHealthyTimerRef.current = null;
    }
    if (geminiGoAwayTimerRef.current) {
      clearTimeout(geminiGoAwayTimerRef.current);
      geminiGoAwayTimerRef.current = null;
    }
    if (geminiErrorWatchdogRef.current) {
      clearTimeout(geminiErrorWatchdogRef.current);
      geminiErrorWatchdogRef.current = null;
    }
  }, []);

  const cleanupGemini = useCallback(() => {
    connectionEpochRef.current += 1;
    clearGeminiTimers();
    const ws = geminiSocketRef.current;
    geminiSocketRef.current = null;
    geminiReadyRef.current = false;
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(1000, 'stopped');
        }
      } catch {
        // ignore close errors
      }
    }
    geminiPendingBufferRef.current.clear();
    geminiTurnTextRef.current = '';
    geminiTurnStartRef.current = 0;
    geminiInterimActiveRef.current = false;
    geminiCommittedRef.current = '';
    geminiReconnectAttemptsRef.current = 0;
    lastKeyIdRef.current = null;
    avoidKeyIdRef.current = null;
    disconnectedToastShownRef.current = false;
    setReconnectAttempt(0);
    setLastError(null);
    setGeminiStatus('idle');
  }, [clearGeminiTimers]);

  const stop = useCallback(() => {
    const targetNoteId = recordingNoteIdRef.current ?? activeNoteIdRef.current;
    shouldKeepRecordingRef.current = false;
    stopTimer();
    setRecording(false);

    // Flush any pending Gemini turn text before closing the socket. The live
    // preview stays visible until the saved segment replaces it.
    const pendingGeminiText = (geminiTurnTextRef.current || interimTextRef.current).trim();
    if (pendingGeminiText && targetNoteId) {
      const pendingStart = geminiTurnStartRef.current;
      geminiTurnTextRef.current = '';
      geminiInterimActiveRef.current = false;
      geminiCommittedRef.current = '';
      void persistSegment(targetNoteId, pendingGeminiText, pendingStart).finally(() => {
        setInterimText((prev) => (prev === pendingGeminiText ? '' : prev));
      });
    } else {
      setInterimText('');
    }
    cleanupGemini();
    resetAudioActivity();
    cleanupStreams();

    recordingNoteIdRef.current = null;
    setRecordingNoteId(null);
    setMode(null);
  }, [cleanupGemini, cleanupStreams, persistSegment, resetAudioActivity, stopTimer]);

  const start = useCallback(
    async (sourceOverride?: AudioSourceMode, opts?: { forceStart?: boolean }) => {
      const targetNoteId = activeNoteIdRef.current;
      if (!targetNoteId) {
        onToast('Open or create a note before starting live transcription.');
        return;
      }
      if (recording && !opts?.forceStart) {
        stop();
        return;
      }
      if (isPrivateRef.current) {
        onToast('Unlock this note before starting live transcription.');
        return;
      }

      const chosenSource = sourceOverride ?? audioSource;
      setAudioSource(chosenSource);
      startedAtRef.current = Date.now();
      setElapsedSec(0);
      setInterimText('');
      resetAudioActivity();
      shouldKeepRecordingRef.current = true;

      if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
        shouldKeepRecordingRef.current = false;
        onToast(
          'Audio capture requires localhost or HTTPS. Open Folio at http://localhost:3000.'
        );
        return;
      }

      if (!geminiConfiguredRef.current) {
        shouldKeepRecordingRef.current = false;
        onToast(
          'Gemini Live transcription is not configured. Ask an admin to add a Gemini API key in the Admin Console.'
        );
        return;
      }

      try {
        // Acquire AudioContext and (for tab/system audio) display media immediately
        // inside the user gesture before awaiting the token request.
        const audioCtx = new AudioContext();
        audioCtxRef.current = audioCtx;
        const mixer = audioCtx.createGain();
        mixer.gain.value = 1;

        if (chosenSource === 'meeting') {
          if (typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
            throw new Error('Tab audio capture is not supported in this browser.');
          }
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: 1 },
            audio: {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            },
            systemAudio: 'include',
            selfBrowserSurface: 'exclude',
            suppressLocalAudioPlayback: false,
          } as DisplayMediaStreamOptions);
          streamsRef.current.push(displayStream);
          const tabAudioTracks = displayStream.getAudioTracks();
          if (tabAudioTracks.length === 0) {
            shouldKeepRecordingRef.current = false;
            cleanupStreams();
            cleanupGemini();
            onToast(
              'No audio was shared. Pick a Browser Tab and enable "Also share tab audio", or share a screen with "Share system audio".'
            );
            return;
          }
          audioCtx.createMediaStreamSource(new MediaStream(tabAudioTracks)).connect(mixer);
          try {
            const micStream = await navigator.mediaDevices.getUserMedia({
              audio: micAudioConstraints(true),
            });
            micStreamRef.current = micStream;
            streamsRef.current.push(micStream);
            audioCtx.createMediaStreamSource(micStream).connect(mixer);
          } catch {
            // Mic optional when capturing tab/system audio
          }
          const handleTrackEnded = () => {
            if (shouldKeepRecordingRef.current) stop();
          };
          displayStream.getVideoTracks()[0]?.addEventListener('ended', handleTrackEnded);
          tabAudioTracks[0]?.addEventListener('ended', handleTrackEnded);
        } else {
          const micStream = await navigator.mediaDevices.getUserMedia({
            audio: micAudioConstraints(noiseCleanup),
          });
          micStreamRef.current = micStream;
          streamsRef.current.push(micStream);
          audioCtx.createMediaStreamSource(micStream).connect(mixer);
        }

        if (!shouldKeepRecordingRef.current) {
          cleanupStreams();
          return;
        }

        setGeminiStatus('connecting');
        setLastError(null);
        setReconnectAttempt(0);
        const tokenRes = await fetch('/api/transcribe/gemini-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: '{}',
        });
        const tokenData = (await tokenRes.json().catch(() => ({}))) as {
          token?: string;
          keyId?: string;
          model?: string;
          vocabulary?: string;
          error?: string;
        };
        if (!tokenRes.ok || !tokenData.token) {
          setGeminiStatus('error');
          setLastError(tokenData.error || 'Could not start Gemini Live transcription.');
          shouldKeepRecordingRef.current = false;
          cleanupStreams();
          onToast(tokenData.error || 'Could not start Gemini Live transcription.');
          return;
        }
        lastKeyIdRef.current = tokenData.keyId ?? null;
        if (audioCtx.state === 'suspended') await audioCtx.resume();

        const initialModel = tokenData.model || geminiModelRef.current;
        const initialVocabulary = parseVocabulary(tokenData.vocabulary ?? geminiVocabularyRef.current);

        geminiReadyRef.current = false;
        geminiTurnTextRef.current = '';
        geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
        geminiCommittedRef.current = '';
        geminiPendingBufferRef.current.clear();
        geminiReconnectAttemptsRef.current = 0;
        disconnectedToastShownRef.current = false;
        avoidKeyIdRef.current = null;

        const sendAudioFrame = (pcm16k: Float32Array): boolean => {
          const activeSocket = geminiSocketRef.current;
          if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN) return false;
          try {
            activeSocket.send(JSON.stringify(buildGeminiAudioMessage(pcm16k)));
            return true;
          } catch {
            return false;
          }
        };

        const sendSetup = (ws: WebSocket, modelId: string, vocab: string[]) => {
          try {
            ws.send(
              JSON.stringify(buildGeminiSetupMessage({ model: modelId, customVocabulary: vocab }))
            );
          } catch {
            // socket closed before setup; onclose handles it
          }
        };

        const flushGeminiTurn = (final: boolean) => {
          const text = (geminiTurnTextRef.current || (final ? interimTextRef.current : '')).trim();
          if (!text) return;
          if (final) {
            geminiTurnTextRef.current = '';
            const startMs = geminiTurnStartRef.current;
            geminiInterimActiveRef.current = false;
            void persistSegment(targetNoteId, text, startMs).finally(() => {
              setInterimText((prev) => (prev === text ? '' : prev));
            });
          }
        };

        /**
         * Commit a Gemini input transcription to the note. Gemini's
         * `inputTranscription` events can be cumulative or repeated within a
         * turn (speaking fast emits several revisions of the same sentence),
         * so compare against what was already committed for this turn and
         * only save genuinely new words.
         */
        const commitGeminiTranscript = (incomingRaw: string) => {
          const incoming = incomingRaw.trim();
          if (!incoming) return;
          const startMs = geminiTurnStartRef.current;
          const committed = geminiCommittedRef.current;
          const comparison = compareTranscriptUpdate(committed, incoming);
          geminiInterimActiveRef.current = false;
          geminiTurnTextRef.current = '';

          if (comparison.kind === 'duplicate') {
            setInterimText('');
            return;
          }
          const toSave =
            comparison.kind === 'extension' && comparison.deltaText
              ? comparison.deltaText
              : incoming;
          geminiCommittedRef.current = comparison.committedText;
          if (toSave.trim()) {
            // Keep any live preview visible until the saved segment replaces it.
            void persistSegment(targetNoteId, toSave, startMs).finally(() => {
              setInterimText((prev) => (prev === toSave.trim() ? '' : prev));
            });
          } else {
            setInterimText('');
          }
        };

        const scheduleReconnect = (params: {
          reason?: string;
          rotateKey?: boolean;
          immediate?: boolean;
          isGoAway?: boolean;
          errorMsg?: string | null;
          retryAfterMs?: number | null;
        }) => {
          if (!shouldKeepRecordingRef.current) return;
          if (geminiReconnectTimerRef.current) {
            clearTimeout(geminiReconnectTimerRef.current);
            geminiReconnectTimerRef.current = null;
          }
          if (params.rotateKey && lastKeyIdRef.current) {
            avoidKeyIdRef.current = lastKeyIdRef.current;
          }
          if (params.isGoAway) {
            // Planned server session rotation — reconnect seamlessly without counting as an error.
            setGeminiStatus('reconnecting');
            geminiReconnectTimerRef.current = setTimeout(() => {
              if (!shouldKeepRecordingRef.current) return;
              connectSocket({ isReconnect: true, avoidKeyId: null });
            }, 0);
            return;
          }

          geminiReconnectAttemptsRef.current += 1;
          const attempt = geminiReconnectAttemptsRef.current;
          setReconnectAttempt(attempt);
          if (params.errorMsg) {
            setLastError(params.errorMsg);
          }

          if (attempt >= ERROR_ESCALATION_ATTEMPTS) {
            setGeminiStatus('error');
            setLastError(
              params.errorMsg || 'Connection lost — continuing to retry automatically.'
            );
            if (attempt === ERROR_ESCALATION_ATTEMPTS) {
              onToast('Connection interrupted — still retrying in the background (audio buffered).');
            }
          } else {
            setGeminiStatus('reconnecting');
            if (!disconnectedToastShownRef.current) {
              disconnectedToastShownRef.current = true;
              onToast('Connection interrupted — reconnecting automatically…');
            }
          }

          const delay =
            typeof params.retryAfterMs === 'number'
              ? params.retryAfterMs
              : params.immediate
              ? 0
              : computeReconnectDelay(attempt - 1);
          geminiReconnectTimerRef.current = setTimeout(() => {
            if (!shouldKeepRecordingRef.current) return;
            connectSocket({ isReconnect: true, avoidKeyId: avoidKeyIdRef.current });
          }, delay);
        };

        const handleDisconnect = (
          epoch: number,
          info: { code?: number; reason?: string; errorMsg?: string | null }
        ) => {
          if (epoch !== connectionEpochRef.current) return;
          if (!shouldKeepRecordingRef.current) return;
          clearGeminiTimers();
          geminiReadyRef.current = false;
          flushGeminiTurn(true);

          const decision = classifyGeminiClose({
            code: info.code,
            reason: info.reason,
            intentional: false,
          });
          if (!decision.retry) return;
          scheduleReconnect({
            reason: info.reason,
            rotateKey: decision.rotateKey,
            isGoAway: decision.category === 'goaway',
            errorMsg: info.errorMsg ?? null,
          });
        };

        const handleGeminiEvent = (
          epoch: number,
          parsed: ReturnType<typeof parseGeminiServerMessage>
        ) => {
          if (epoch !== connectionEpochRef.current) return;
          if (parsed.kind === 'setup_complete') {
            if (geminiSetupTimerRef.current) {
              clearTimeout(geminiSetupTimerRef.current);
              geminiSetupTimerRef.current = null;
            }
            if (geminiErrorWatchdogRef.current) {
              clearTimeout(geminiErrorWatchdogRef.current);
              geminiErrorWatchdogRef.current = null;
            }
            geminiReadyRef.current = true;
            setGeminiStatus('ready');
            setLastError(null);
            // Reset retry counter only after sustained healthy uptime (not on flaky flaps).
            if (geminiHealthyTimerRef.current) clearTimeout(geminiHealthyTimerRef.current);
            geminiHealthyTimerRef.current = setTimeout(() => {
              if (epoch !== connectionEpochRef.current || !geminiReadyRef.current) return;
              geminiReconnectAttemptsRef.current = 0;
              setReconnectAttempt(0);
              avoidKeyIdRef.current = null;
            }, HEALTHY_UPTIME_RESET_MS);
            if (disconnectedToastShownRef.current) {
              disconnectedToastShownRef.current = false;
              onToast('Reconnected — live transcription resumed.');
            }
            // Flush audio captured while connecting/reconnecting.
            const pending = geminiPendingBufferRef.current.drain();
            for (const chunk of pending) {
              if (!sendAudioFrame(chunk)) {
                geminiPendingBufferRef.current.push(chunk);
              }
            }
            return;
          }
          if (parsed.kind === 'interim_transcript' && parsed.text) {
            const shown = deriveGeminiInterimDisplay(geminiCommittedRef.current, parsed.text);
            if (shown.duplicate || !shown.display) {
              geminiTurnTextRef.current = '';
              setInterimText('');
              return;
            }
            if (!geminiTurnTextRef.current && !geminiInterimActiveRef.current) {
              geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
            }
            geminiInterimActiveRef.current = true;
            geminiTurnTextRef.current = shown.display;
            setInterimText(shown.display);
            if (parsed.endOfTurn) {
              flushGeminiTurn(true);
              geminiCommittedRef.current = '';
              geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
            }
            return;
          }
          if (parsed.kind === 'final_transcript' && parsed.text) {
            commitGeminiTranscript(parsed.text);
            if (parsed.endOfTurn) {
              geminiCommittedRef.current = '';
            }
            geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
            return;
          }
          if (parsed.kind === 'turn_complete' || parsed.kind === 'activity_end') {
            if (geminiInterimActiveRef.current || geminiTurnTextRef.current) {
              flushGeminiTurn(true);
            }
            geminiCommittedRef.current = '';
            geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
            return;
          }
          if (parsed.kind === 'go_away') {
            // Proactively reconnect just before the server closes the session.
            const delayMs = nextGoAwayDelayMs(parsed.timeLeftMs);
            flushGeminiTurn(true);
            if (geminiGoAwayTimerRef.current) clearTimeout(geminiGoAwayTimerRef.current);
            geminiGoAwayTimerRef.current = setTimeout(() => {
              if (epoch !== connectionEpochRef.current || !shouldKeepRecordingRef.current) return;
              try {
                geminiSocketRef.current?.close(1000, 'goaway');
              } catch {
                // ignore
              }
              scheduleReconnect({ reason: 'goaway', isGoAway: true });
            }, delayMs);
            return;
          }
          if (parsed.kind === 'error') {
            console.error('[gemini-live] server error:', parsed.error);
            if (parsed.error && /429|quota|resource_exhausted|rate/i.test(parsed.error)) {
              const activeSocket = geminiSocketRef.current;
              if (activeSocket) {
                activeSocket.onclose = null;
                try {
                  activeSocket.close(4001, 'quota_error');
                } catch {
                  // ignore
                }
              }
              handleDisconnect(epoch, {
                code: 4001,
                reason: parsed.error,
                errorMsg: parsed.error,
              });
            }
          }
        };

        const openSocketWithToken = (params: {
          token: string;
          modelId: string;
          vocab: string[];
        }) => {
          if (!shouldKeepRecordingRef.current) return;
          connectionEpochRef.current += 1;
          const epoch = connectionEpochRef.current;
          clearGeminiTimers();

          const prev = geminiSocketRef.current;
          if (prev) {
            try {
              prev.onopen = null;
              prev.onmessage = null;
              prev.onerror = null;
              prev.onclose = null;
              if (prev.readyState === WebSocket.OPEN || prev.readyState === WebSocket.CONNECTING) {
                prev.close(1000, 'replaced');
              }
            } catch {
              // ignore
            }
          }

          const socket = new WebSocket(buildGeminiLiveWsUrl(params.token));
          socket.binaryType = 'arraybuffer';
          geminiSocketRef.current = socket;
          geminiReadyRef.current = false;

          socket.onopen = () => {
            if (epoch !== connectionEpochRef.current) return;
            sendSetup(socket, params.modelId, params.vocab);
            geminiSetupTimerRef.current = setTimeout(() => {
              if (epoch !== connectionEpochRef.current || geminiReadyRef.current) return;
              socket.onclose = null;
              try {
                socket.close(4000, 'setup_timeout');
              } catch {
                // ignore
              }
              handleDisconnect(epoch, {
                code: 4000,
                reason: 'setup_timeout',
                errorMsg: 'Connection setup timed out — retrying…',
              });
            }, GEMINI_SETUP_TIMEOUT_MS);
          };

          socket.onmessage = async (ev) => {
            const text = await decodeGeminiWsPayload(ev.data);
            if (!text || epoch !== connectionEpochRef.current) return;
            handleGeminiEvent(epoch, parseGeminiServerMessage(text));
          };

          socket.onerror = () => {
            if (epoch !== connectionEpochRef.current || !shouldKeepRecordingRef.current) return;
            // Don't flash terminal error before onclose fires; guard with a watchdog
            // in case a half-open socket emits error without closing.
            setGeminiStatus('reconnecting');
            if (geminiErrorWatchdogRef.current) clearTimeout(geminiErrorWatchdogRef.current);
            geminiErrorWatchdogRef.current = setTimeout(() => {
              if (epoch !== connectionEpochRef.current || !shouldKeepRecordingRef.current) return;
              if (geminiReadyRef.current) return;
              handleDisconnect(epoch, {
                code: 1006,
                reason: 'ws_error_watchdog',
                errorMsg: 'Network error — reconnecting…',
              });
            }, 2000);
          };

          socket.onclose = (ev) => {
            handleDisconnect(epoch, { code: ev.code, reason: ev.reason });
          };
        };

        const connectSocket = (opts: { isReconnect: boolean; avoidKeyId?: string | null }) => {
          if (!shouldKeepRecordingRef.current) return;
          setGeminiStatus(opts.isReconnect ? 'reconnecting' : 'connecting');
          void (async () => {
            try {
              const res = await fetch('/api/transcribe/gemini-token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify(
                  opts.avoidKeyId ? { avoidKeyId: opts.avoidKeyId } : {}
                ),
              });
              const data = (await res.json().catch(() => ({}))) as {
                token?: string;
                keyId?: string;
                model?: string;
                vocabulary?: string;
                error?: string;
              };
              if (!shouldKeepRecordingRef.current) return;
              if (!res.ok || !data.token) {
                const msg = data.error || `Token request failed (HTTP ${res.status})`;
                if (isRetryableTokenStatus(res.status)) {
                  scheduleReconnect({
                    rotateKey: res.status === 429,
                    retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
                    errorMsg: msg,
                  });
                } else {
                  setGeminiStatus('error');
                  setLastError(msg);
                  onToast(msg);
                }
                return;
              }
              lastKeyIdRef.current = data.keyId ?? null;
              openSocketWithToken({
                token: data.token,
                modelId: data.model || initialModel,
                vocab: parseVocabulary(data.vocabulary ?? geminiVocabularyRef.current),
              });
            } catch {
              if (!shouldKeepRecordingRef.current) return;
              scheduleReconnect({ errorMsg: 'Network unavailable — retrying automatically.' });
            }
          })();
        };

        connectSocketRef.current = connectSocket;
        openSocketWithToken({
          token: tokenData.token,
          modelId: initialModel,
          vocab: initialVocabulary,
        });

        // Continuous PCM capture -> 16 kHz -> Gemini realtimeInput frames
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        const silentSink = audioCtx.createGain();
        silentSink.gain.value = 0;
        const nativeRate = audioCtx.sampleRate;
        let lastMeterUpdate = 0;
        const geminiVoiceThreshold = 0.008;

        processor.onaudioprocess = (ev) => {
          if (!shouldKeepRecordingRef.current) return;
          const input = ev.inputBuffer.getChannelData(0);
          let sumSq = 0;
          for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
          const rms = Math.sqrt(sumSq / input.length);
          const now = Date.now();
          if (now - lastMeterUpdate > 110) {
            lastMeterUpdate = now;
            publishAudioActivity(rms, geminiVoiceThreshold, now);
          }

          const pcm16k = resampleTo16k(input, nativeRate);
          if (geminiReadyRef.current && sendAudioFrame(pcm16k)) {
            return;
          }
          // Buffer up to ~20 seconds of audio while connecting or reconnecting.
          geminiPendingBufferRef.current.push(pcm16k);
        };

        mixer.connect(processor);
        processor.connect(silentSink);
        silentSink.connect(audioCtx.destination);
        processorRef.current = processor;

        recordingNoteIdRef.current = targetNoteId;
        setRecordingNoteId(targetNoteId);
        setMode(chosenSource === 'meeting' ? 'audio' : 'speech');
        setRecording(true);
        timerRef.current = setInterval(() => {
          setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
        }, 1000);
        onToast('Live transcription active (Gemini Live).');
      } catch (err) {
        shouldKeepRecordingRef.current = false;
        cleanupStreams();
        cleanupGemini();
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError') {
          onToast(
            chosenSource === 'meeting'
              ? 'Tab capture cancelled. Pick a browser tab and enable "Also share tab audio".'
              : 'Microphone permission denied. Allow microphone access in your browser.'
          );
        } else {
          onToast(
            `Could not start Gemini Live transcription${err instanceof Error ? `: ${err.message}` : '.'}`
          );
        }
      }
    },
    [
      audioSource,
      clearGeminiTimers,
      cleanupGemini,
      cleanupStreams,
      noiseCleanup,
      onToast,
      persistSegment,
      publishAudioActivity,
      recording,
      resetAudioActivity,
      stop,
    ]
  );

  const retryNow = useCallback(() => {
    if (shouldKeepRecordingRef.current && connectSocketRef.current) {
      if (geminiReconnectTimerRef.current) {
        clearTimeout(geminiReconnectTimerRef.current);
        geminiReconnectTimerRef.current = null;
      }
      geminiReconnectAttemptsRef.current = 0;
      setReconnectAttempt(0);
      setLastError(null);
      connectSocketRef.current({ isReconnect: true, avoidKeyId: lastKeyIdRef.current });
      return;
    }
    void start();
  }, [start]);

  // Immediately kick off a reconnect when the browser comes back online.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => {
      if (!shouldKeepRecordingRef.current || geminiReadyRef.current) return;
      if (!connectSocketRef.current) return;
      if (geminiReconnectTimerRef.current) {
        clearTimeout(geminiReconnectTimerRef.current);
        geminiReconnectTimerRef.current = null;
      }
      connectSocketRef.current({ isReconnect: true, avoidKeyId: avoidKeyIdRef.current });
    };
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  useEffect(() => {
    return () => {
      shouldKeepRecordingRef.current = false;
      connectSocketRef.current = null;
      stopTimer();
      cleanupGemini();
      cleanupStreams();
    };
  }, [cleanupGemini, cleanupStreams, stopTimer]);

  const setNoiseCleanup = useCallback((next: boolean) => {
    setNoiseCleanupState(next);
    if (audioSource === 'mic' && micStreamRef.current) {
      const constraints = micAudioConstraints(next);
      for (const track of micStreamRef.current.getAudioTracks()) {
        void track.applyConstraints(constraints).catch(() => {});
      }
    }
  }, [audioSource]);

  const switchAudioSource = useCallback((nextSource: AudioSourceMode) => {
    setAudioSource(nextSource);
    if (shouldKeepRecordingRef.current && nextSource !== audioSource) {
      stop();
      void start(nextSource, { forceStart: true });
    }
  }, [audioSource, start, stop]);

  const elapsedFormatted = `${String(Math.floor(elapsedSec / 60)).padStart(2, '0')}:${String(
    elapsedSec % 60
  ).padStart(2, '0')}`;

  return {
    recording,
    isRecording: recording,
    recordingNoteId,
    elapsedFormatted,
    mode,
    audioSource,
    setAudioSource,
    switchAudioSource,
    geminiConfigured,
    geminiStatus,
    reconnectAttempt,
    lastError,
    retryNow,
    stripFillers,
    setStripFillers,
    noiseCleanup,
    setNoiseCleanup,
    interimText,
    speaking,
    elapsedSec,
    audioLevel,
    start,
    stop,
    toggle: () => {
      if (recording) {
        stop();
      } else {
        void start();
      }
    },
  };
}
