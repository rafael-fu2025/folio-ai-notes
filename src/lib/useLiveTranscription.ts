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

export type AudioSourceMode = 'mic' | 'meeting';
export type GeminiSessionStatus = 'idle' | 'connecting' | 'ready' | 'error';

const TARGET_SAMPLE_RATE = 16000;
const MAX_PENDING_SECONDS = 5;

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
  onSegmentsSaved,
  onToast,
}: Options) {
  const [geminiStatus, setGeminiStatus] = useState<GeminiSessionStatus>('idle');
  const [recording, setRecording] = useState(false);
  const [recordingNoteId, setRecordingNoteId] = useState<string | null>(null);
  const [mode, setMode] = useState<'speech' | 'audio' | null>(null);
  const [audioSource, setAudioSource] = useState<AudioSourceMode>('mic');
  const [stripFillers, setStripFillers] = useState<boolean>(true);
  const [noiseCleanup, setNoiseCleanup] = useState<boolean>(true);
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
  const geminiPendingChunksRef = useRef<Float32Array[]>([]);
  const geminiPendingSamplesRef = useRef(0);
  const geminiReconnectAttemptsRef = useRef(0);
  const geminiReconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const geminiConfiguredRef = useRef(geminiConfigured);
  const geminiModelRef = useRef(geminiModel);
  const geminiVocabularyRef = useRef(geminiVocabulary);
  const streamsRef = useRef<MediaStream[]>([]);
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
          if (res.status >= 500) {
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
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }, []);

  const cleanupGemini = useCallback(() => {
    if (geminiReconnectTimerRef.current) {
      clearTimeout(geminiReconnectTimerRef.current);
      geminiReconnectTimerRef.current = null;
    }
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
    geminiPendingChunksRef.current = [];
    geminiPendingSamplesRef.current = 0;
    geminiTurnTextRef.current = '';
    geminiTurnStartRef.current = 0;
    geminiInterimActiveRef.current = false;
    geminiCommittedRef.current = '';
    setGeminiStatus('idle');
  }, []);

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
    async (sourceOverride?: AudioSourceMode) => {
      const targetNoteId = activeNoteIdRef.current;
      if (!targetNoteId) {
        onToast('Open or create a note before starting live transcription.');
        return;
      }
      if (recording) {
        stop();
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
        setGeminiStatus('connecting');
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
        if (!tokenRes.ok || !tokenData.token) {
          setGeminiStatus('error');
          shouldKeepRecordingRef.current = false;
          onToast(tokenData.error || 'Could not start Gemini Live transcription.');
          return;
        }

        const audioCtx = new AudioContext();
        if (audioCtx.state === 'suspended') await audioCtx.resume();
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
              suppressLocalAudioPlayback: false,
            } as MediaTrackConstraints,
            systemAudio: 'include',
            selfBrowserSurface: 'exclude',
          } as DisplayMediaStreamOptions);
          streamsRef.current.push(displayStream);
          const tabAudioTracks = displayStream.getAudioTracks();
          if (tabAudioTracks.length === 0) {
            shouldKeepRecordingRef.current = false;
            cleanupStreams();
            cleanupGemini();
            onToast(
              'No tab audio was shared. Pick a Browser Tab and turn ON "Also share tab audio" (or Share System Audio).'
            );
            return;
          }
          audioCtx.createMediaStreamSource(new MediaStream(tabAudioTracks)).connect(mixer);
          try {
            const micStream = await navigator.mediaDevices.getUserMedia({
              audio: noiseCleanup
                ? { noiseSuppression: true, echoCancellation: true, autoGainControl: true }
                : true,
            });
            streamsRef.current.push(micStream);
            audioCtx.createMediaStreamSource(micStream).connect(mixer);
          } catch {
            // Mic optional when capturing tab audio
          }
          const handleTrackEnded = () => {
            if (shouldKeepRecordingRef.current) stop();
          };
          displayStream.getVideoTracks()[0]?.addEventListener('ended', handleTrackEnded);
          tabAudioTracks[0]?.addEventListener('ended', handleTrackEnded);
        } else {
          const micStream = await navigator.mediaDevices.getUserMedia({
            audio: noiseCleanup
              ? { noiseSuppression: true, echoCancellation: true, autoGainControl: true }
              : true,
          });
          streamsRef.current.push(micStream);
          audioCtx.createMediaStreamSource(micStream).connect(mixer);
        }

        const model = tokenData.model || geminiModelRef.current;
        const vocabulary = parseVocabulary(tokenData.vocabulary ?? geminiVocabularyRef.current);
        const wsUrl = buildGeminiLiveWsUrl(tokenData.token);

        const socket = new WebSocket(wsUrl);
        // Gemini Live sends JSON in binary frames as well as text frames; decode
        // binary frames as ArrayBuffer so onmessage can read the JSON payload.
        socket.binaryType = 'arraybuffer';
        geminiSocketRef.current = socket;
        geminiReadyRef.current = false;
        geminiTurnTextRef.current = '';
        geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
        geminiCommittedRef.current = '';
        geminiPendingChunksRef.current = [];
        geminiPendingSamplesRef.current = 0;
        geminiReconnectAttemptsRef.current = 0;

        const sendAudioFrame = (pcm16k: Float32Array) => {
          const activeSocket = geminiSocketRef.current;
          if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN) return;
          try {
            activeSocket.send(JSON.stringify(buildGeminiAudioMessage(pcm16k)));
          } catch {
            // ignore send failures; connection state handles reconnect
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
          const text = geminiTurnTextRef.current.trim();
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

        // Gemini Live sends JSON in binary frames as well as text frames, so
        // decode both before parsing. onmessage is async but the browser
        // delivers messages in order, so awaited handlers stay sequential.
        //
        // Protocol observed on gemini-transcribe-live-1:
        //   interimInputTranscription.text  -> live partial hypothesis
        //   inputTranscription.text         -> finalized segment text
        //   generationComplete (or turnComplete) -> end of turn
        //   voiceActivity ACTIVITY_START/END -> pause boundaries
        const handleGeminiEvent = (parsed: ReturnType<typeof parseGeminiServerMessage>) => {
          if (parsed.kind === 'setup_complete') {
            geminiReadyRef.current = true;
            geminiReconnectAttemptsRef.current = 0;
            setGeminiStatus('ready');
            // Flush audio captured while connecting.
            const pending = geminiPendingChunksRef.current;
            geminiPendingChunksRef.current = [];
            geminiPendingSamplesRef.current = 0;
            for (const chunk of pending) sendAudioFrame(chunk);
            return;
          }
          if (parsed.kind === 'interim_transcript' && parsed.text) {
            const shown = deriveGeminiInterimDisplay(geminiCommittedRef.current, parsed.text);
            if (shown.duplicate || !shown.display) {
              // Already committed (trailing hypothesis after a final) — ignore.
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
            // Some models signal end-of-turn (or end-of-speech) without a
            // preceding final transcript; commit the last hypothesis so a
            // pause never clears words that were already shown.
            if (geminiInterimActiveRef.current || geminiTurnTextRef.current) {
              flushGeminiTurn(true);
            }
            geminiCommittedRef.current = '';
            geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
            return;
          }
          if (parsed.kind === 'go_away') {
            // Server is shutting the session down; close and reconnect if still recording.
            try {
              const activeSocket = geminiSocketRef.current;
              activeSocket?.close(1000, 'goaway');
            } catch {
              // ignore
            }
            return;
          }
          if (parsed.kind === 'error') {
            console.error('[gemini-live] server error:', parsed.error);
          }
        };

        socket.onopen = () => {
          sendSetup(socket, model, vocabulary);
        };

        socket.onmessage = async (ev) => {
          const text = await decodeGeminiWsPayload(ev.data);
          if (!text) return;
          handleGeminiEvent(parseGeminiServerMessage(text));
        };

        socket.onerror = () => {
          setGeminiStatus('error');
        };

        socket.onclose = () => {
          geminiReadyRef.current = false;
          if (!shouldKeepRecordingRef.current) return;
          // Unexpected close (inactivity timeout, network drop, token expiry):
          // flush any partial text and reconnect with a fresh ephemeral token.
          flushGeminiTurn(true);
          geminiReconnectAttemptsRef.current += 1;
          if (geminiReconnectAttemptsRef.current > 3) {
            setGeminiStatus('error');
            shouldKeepRecordingRef.current = false;
            stop();
            onToast('Gemini Live transcription disconnected. Try starting again.');
            return;
          }
          setGeminiStatus('connecting');
          if (geminiReconnectTimerRef.current) clearTimeout(geminiReconnectTimerRef.current);
          geminiReconnectTimerRef.current = setTimeout(() => {
            if (!shouldKeepRecordingRef.current) return;
            void (async () => {
              try {
                const res = await fetch('/api/transcribe/gemini-token', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'same-origin',
                  body: '{}',
                });
                const data = (await res.json().catch(() => ({}))) as {
                  token?: string;
                  model?: string;
                  vocabulary?: string;
                  error?: string;
                };
                if (!res.ok || !data.token || !shouldKeepRecordingRef.current) {
                  setGeminiStatus('error');
                  return;
                }
                const next = new WebSocket(buildGeminiLiveWsUrl(data.token));
                next.binaryType = 'arraybuffer';
                geminiSocketRef.current = next;
                geminiReadyRef.current = false;
                const nextModel = data.model || model;
                const nextVocabulary = parseVocabulary(
                  data.vocabulary ?? geminiVocabularyRef.current
                );
                next.onopen = () => sendSetup(next, nextModel, nextVocabulary);
                next.onmessage = async (msgEv) => {
                  const text = await decodeGeminiWsPayload(msgEv.data);
                  if (!text) return;
                  handleGeminiEvent(parseGeminiServerMessage(text));
                };
                next.onerror = () => setGeminiStatus('error');
                next.onclose = socket.onclose;
              } catch {
                setGeminiStatus('error');
              }
            })();
          }, 400);
        };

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
          if (geminiReadyRef.current) {
            sendAudioFrame(pcm16k);
          } else {
            // Buffer up to ~5 seconds of audio while the socket/setup completes.
            geminiPendingChunksRef.current.push(pcm16k);
            geminiPendingSamplesRef.current += pcm16k.length;
            while (
              geminiPendingSamplesRef.current > TARGET_SAMPLE_RATE * MAX_PENDING_SECONDS &&
              geminiPendingChunksRef.current.length > 0
            ) {
              const dropped = geminiPendingChunksRef.current.shift();
              geminiPendingSamplesRef.current -= dropped?.length ?? 0;
            }
          }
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

  useEffect(() => {
    return () => {
      shouldKeepRecordingRef.current = false;
      stopTimer();
      cleanupGemini();
      cleanupStreams();
    };
  }, [cleanupGemini, cleanupStreams, stopTimer]);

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
    geminiConfigured,
    geminiStatus,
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
