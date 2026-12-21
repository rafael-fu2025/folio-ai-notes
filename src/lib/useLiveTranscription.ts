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

export type AudioSourceMode = 'mic' | 'meeting';
export type WhisperModelStatus = 'idle' | 'loading' | 'ready' | 'error';
export type TranscriptionEngine = 'browser' | 'gemini' | 'local';
export type GeminiSessionStatus = 'idle' | 'connecting' | 'ready' | 'error';

// Minimal typings for the Web Speech API (not fully present in TS DOM libs).
interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}
interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export const SPEECH_LANGUAGES = [
  { value: 'en-US', label: 'English (US)' },
  { value: 'fil-PH', label: 'Filipino' },
  { value: 'es-ES', label: 'Spanish' },
  { value: 'ja-JP', label: 'Japanese' },
  { value: 'fr-FR', label: 'French' },
  { value: 'de-DE', label: 'German' },
  { value: 'ko-KR', label: 'Korean' },
  { value: 'zh-CN', label: 'Chinese' },
];

const TARGET_SAMPLE_RATE = 16000;
// Adaptive VAD: threshold is derived from the observed noise floor (bounded below/above).
const VAD_MIN_THRESHOLD = 0.006;
const VAD_MAX_THRESHOLD = 0.05;
const VAD_NOISE_MULTIPLIER = 2.8;
const MIN_SPEECH_MS = 400;
const SILENCE_FLUSH_MS = 700;
// Flush continuous speech every ~6s so text appears while the speaker is still talking
// without cutting sentences too aggressively (Whisper accuracy drops on very short chunks).
const MAX_UTTERANCE_MS = 6000;
const PRE_ROLL_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.35);

function cleanFillerWords(input: string): string {
  const cleaned = input
    .replace(/\b(um+|uh+|erm+|hmm+)\b[,.]?\s*/gi, '')
    .replace(/\b(you know|i mean)\b[,.]?\s*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function resampleTo16k(input: Float32Array, fromRate: number): Float32Array {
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

function concatFloat32(chunks: Float32Array[]): Float32Array {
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

function pickSupportedAudioMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return undefined;
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m));
}

interface Options {
  noteId: string | null;
  speakerLabel?: string;
  /** Whether the admin has configured a Gemini API key for the Gemini Live engine. */
  geminiConfigured?: boolean;
  /** Gemini Live model id (e.g. gemini-transcribe-live-1). */
  geminiModel?: string;
  /** Custom vocabulary (comma/newline separated) for Gemini Live transcription. */
  geminiVocabulary?: string;
  onSegmentsSaved: (noteId: string, segments: TranscriptSegment[]) => void;
  onAudioSaved?: (noteId: string) => void;
  onToast: (msg: string) => void;
}

export function useLiveTranscription({
  noteId,
  speakerLabel = 'You',
  geminiConfigured = false,
  geminiModel = 'gemini-transcribe-live-1',
  geminiVocabulary = '',
  onSegmentsSaved,
  onAudioSaved,
  onToast,
}: Options) {
  const [engine, setEngine] = useState<TranscriptionEngine>('browser');
  const [browserSupported, setBrowserSupported] = useState(false);
  const [geminiStatus, setGeminiStatus] = useState<GeminiSessionStatus>('idle');
  const [recording, setRecording] = useState(false);
  const [recordingNoteId, setRecordingNoteId] = useState<string | null>(null);
  const [mode, setMode] = useState<'speech' | 'audio' | null>(null);
  const [audioSource, setAudioSource] = useState<AudioSourceMode>('mic');
  const [language, setLanguage] = useState<string>('en-US');
  const [stripFillers, setStripFillers] = useState<boolean>(true);
  const [noiseCleanup, setNoiseCleanup] = useState<boolean>(true);
  const [interimText, setInterimText] = useState('');
  const interimTextRef = useRef('');
  useEffect(() => {
    interimTextRef.current = interimText;
  }, [interimText]);
  const [speaking, setSpeaking] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [modelStatus, setModelStatus] = useState<WhisperModelStatus>('idle');
  const [modelProgress, setModelProgress] = useState(0);
  const [modelBackend, setModelBackend] = useState<'webgpu' | 'wasm' | null>(null);
  const [modelName, setModelName] = useState<string | null>(null);
  const [pendingChunks, setPendingChunks] = useState(0);

  const workerRef = useRef<Worker | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const wantListeningRef = useRef(false);
  const browserRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const browserErrorCountRef = useRef(0);
  // Gemini Live WebSocket state
  const geminiSocketRef = useRef<WebSocket | null>(null);
  const geminiReadyRef = useRef(false);
  const geminiInterimActiveRef = useRef(false);
  const geminiTurnTextRef = useRef('');
  const geminiTurnStartRef = useRef(0);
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
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeNoteIdRef = useRef<string | null>(noteId);
  const recordingNoteIdRef = useRef<string | null>(null);
  const shouldKeepRecordingRef = useRef(false);
  const speakerRef = useRef<string>(speakerLabel);
  const languageRef = useRef<string>(language);
  const stripFillersRef = useRef<boolean>(stripFillers);
  const lastSavedByNoteRef = useRef<Map<string, { text: string; at: number }>>(new Map());
  const offlineNoticeShownRef = useRef(false);

  // VAD utterance buffer refs (16kHz mono PCM)
  const preRollRef = useRef<Float32Array>(new Float32Array(0));
  const speechChunksRef = useRef<Float32Array[]>([]);
  const speechSampleCountRef = useRef<number>(0);
  const isSpeakingRef = useRef<boolean>(false);
  const utteranceStartMsRef = useRef<number>(0);
  const lastVoiceAtRef = useRef<number>(0);
  const noiseFloorRef = useRef<number>(0.002);

  useEffect(() => {
    activeNoteIdRef.current = noteId;
  }, [noteId]);

  useEffect(() => {
    setBrowserSupported(Boolean(getSpeechRecognitionCtor()));
  }, []);

  useEffect(() => {
    geminiConfiguredRef.current = geminiConfigured;
    geminiModelRef.current = geminiModel;
    geminiVocabularyRef.current = geminiVocabulary;
  }, [geminiConfigured, geminiModel, geminiVocabulary]);

  useEffect(() => {
    speakerRef.current = speakerLabel || 'You';
  }, [speakerLabel]);

  useEffect(() => {
    languageRef.current = language;
  }, [language]);

  useEffect(() => {
    stripFillersRef.current = stripFillers;
  }, [stripFillers]);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setAudioLevel(0);
    setSpeaking(false);
  }, []);

  const persistSegment = useCallback(
    async (targetNoteId: string, text: string, startMs: number): Promise<boolean> => {
      const processed = stripFillersRef.current ? cleanFillerWords(text) : text.trim();
      if (!processed) return false;
      const now = Date.now();
      const last = lastSavedByNoteRef.current.get(targetNoteId);
      if (
        last &&
        last.text.toLowerCase() === processed.toLowerCase() &&
        now - last.at < 2500
      ) {
        return true;
      }
      lastSavedByNoteRef.current.set(targetNoteId, { text: processed, at: now });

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

  const ensureWorker = useCallback(() => {
    if (workerRef.current) return workerRef.current;
    const worker = new Worker('/workers/whisper-worker.mjs', {
      type: 'module',
    });

    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as
        | { type: 'status'; status: 'loading' | 'ready'; backend?: 'webgpu' | 'wasm'; model?: string }
        | { type: 'progress'; progress: number }
        | { type: 'result'; id: string; noteId: string; startMs: number; text: string }
        | { type: 'job_error'; id: string; error: string }
        | { type: 'error'; error: string };

      if (!msg) return;

      if (msg.type === 'status') {
        setModelStatus(msg.status);
        if (msg.backend) setModelBackend(msg.backend);
        if (msg.model) setModelName(msg.model.replace(/^.*\//, ''));
        if (msg.status === 'ready') {
          setModelProgress(100);
        }
      } else if (msg.type === 'progress') {
        setModelStatus('loading');
        setModelProgress(msg.progress);
      } else if (msg.type === 'result') {
        setPendingChunks((n) => Math.max(0, n - 1));
        setInterimText('');
        if (msg.text) {
          void persistSegment(msg.noteId, msg.text, msg.startMs);
        }
      } else if (msg.type === 'job_error') {
        setPendingChunks((n) => Math.max(0, n - 1));
        setInterimText('');
      } else if (msg.type === 'error') {
        setPendingChunks(0);
        setInterimText('');
        setModelStatus('error');
        onToast(msg.error || 'Local Whisper engine failed to initialize.');
      }
    };

    worker.onerror = () => {
      setModelStatus('error');
      setPendingChunks(0);
      onToast('Transcription worker encountered an error. Try starting again.');
    };

    workerRef.current = worker;
    return worker;
  }, [onToast, persistSegment]);

  const flushSpeechBuffer = useCallback(
    (targetNoteId: string, force = false) => {
      const chunks = speechChunksRef.current;
      const sampleCount = speechSampleCountRef.current;
      speechChunksRef.current = [];
      speechSampleCountRef.current = 0;
      isSpeakingRef.current = false;
      preRollRef.current = new Float32Array(0);
      setSpeaking(false);

      const minSamples = Math.round((TARGET_SAMPLE_RATE * (force ? 300 : MIN_SPEECH_MS)) / 1000);
      if (chunks.length === 0 || sampleCount < minSamples) {
        return;
      }

      const pcm = concatFloat32(chunks);
      const startMs = utteranceStartMsRef.current;
      const worker = ensureWorker();
      setPendingChunks((n) => n + 1);
      setInterimText('Transcribing speech...');
      worker.postMessage(
        {
          type: 'transcribe',
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          noteId: targetNoteId,
          startMs,
          language: languageRef.current,
          audio: pcm,
        },
        [pcm.buffer]
      );
    },
    [ensureWorker]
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
    setGeminiStatus('idle');
  }, []);

  const stop = useCallback(() => {
    const targetNoteId = recordingNoteIdRef.current ?? activeNoteIdRef.current;
    shouldKeepRecordingRef.current = false;
    wantListeningRef.current = false;
    stopTimer();
    setRecording(false);

    // Flush any pending Gemini turn text before closing the socket.
    if (geminiTurnTextRef.current.trim() && targetNoteId) {
      const pendingText = geminiTurnTextRef.current;
      const pendingStart = geminiTurnStartRef.current;
      geminiTurnTextRef.current = '';
      void persistSegment(targetNoteId, pendingText, pendingStart);
    }
    if (geminiInterimActiveRef.current && interimTextRef.current.trim() && targetNoteId) {
      // No final transcript arrived before the user stopped; keep the last hypothesis.
      const pendingText = interimTextRef.current.trim();
      const pendingStart = geminiTurnStartRef.current;
      geminiInterimActiveRef.current = false;
      void persistSegment(targetNoteId, pendingText, pendingStart);
    }
    cleanupGemini();

    // Stop browser speech recognition (onend may still deliver a final result).
    if (browserRestartTimerRef.current) {
      clearTimeout(browserRestartTimerRef.current);
      browserRestartTimerRef.current = null;
    }
    if (recognitionRef.current) {
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      try {
        rec.onend = null;
        rec.stop();
      } catch {
        try {
          rec.abort();
        } catch {
          // ignore
        }
      }
    }
    setInterimText('');
    setSpeaking(false);

    if (targetNoteId) {
      flushSpeechBuffer(targetNoteId, true);
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.requestData();
        mediaRecorderRef.current.stop();
      } catch {
        cleanupStreams();
      }
    } else {
      cleanupStreams();
    }

    preRollRef.current = new Float32Array(0);
    recordingNoteIdRef.current = null;
    setRecordingNoteId(null);
    setMode(null);
  }, [cleanupGemini, cleanupStreams, flushSpeechBuffer, persistSegment, stopTimer]);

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
      setAudioLevel(0);
      setInterimText('');
      speechChunksRef.current = [];
      speechSampleCountRef.current = 0;
      preRollRef.current = new Float32Array(0);
      isSpeakingRef.current = false;
      noiseFloorRef.current = 0.002;
      setSpeaking(false);
      shouldKeepRecordingRef.current = true;

      if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
        shouldKeepRecordingRef.current = false;
        onToast(
          'Audio capture requires localhost or HTTPS. Open Folio at http://localhost:3000.'
        );
        return;
      }

      // ── Gemini Live engine (gemini-transcribe-live-1 over WebSocket) ──
      // Cloud streaming transcription with the best accuracy. The browser only
      // ever receives a short-lived ephemeral token from our server route.
      if (engine === 'gemini') {
        if (!geminiConfiguredRef.current) {
          shouldKeepRecordingRef.current = false;
          onToast('Gemini Live transcription is not configured. Ask an admin to add a Gemini API key in the Admin Console.');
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
          geminiPendingChunksRef.current = [];
          geminiPendingSamplesRef.current = 0;
          geminiReconnectAttemptsRef.current = 0;

          const sendSetup = () => {
            try {
              socket.send(JSON.stringify(buildGeminiSetupMessage({ model, customVocabulary: vocabulary })));
            } catch {
              // socket closed before setup; onclose handles it
            }
          };

          const sendAudioFrame = (pcm16k: Float32Array) => {
            if (socket.readyState !== WebSocket.OPEN) return;
            try {
              socket.send(JSON.stringify(buildGeminiAudioMessage(pcm16k)));
            } catch {
              // ignore send failures; connection state handles reconnect
            }
          };

          const flushGeminiTurn = (final: boolean) => {
            const text = geminiTurnTextRef.current.trim();
            if (!text) return;
            if (final) {
              geminiTurnTextRef.current = '';
              const startMs = geminiTurnStartRef.current;
              setInterimText('');
              void persistSegment(targetNoteId, text, startMs);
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
              if (!geminiTurnTextRef.current && !geminiInterimActiveRef.current) {
                geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
              }
              geminiInterimActiveRef.current = true;
              setInterimText(parsed.text.trim());
              return;
            }
            if (parsed.kind === 'final_transcript' && parsed.text) {
              const startMs = geminiTurnStartRef.current;
              geminiInterimActiveRef.current = false;
              geminiTurnTextRef.current = '';
              setInterimText('');
              void persistSegment(targetNoteId, parsed.text.trim(), startMs);
              geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
              return;
            }
            if (parsed.kind === 'turn_complete') {
              // Some models signal end-of-turn without a preceding final transcript.
              if (geminiInterimActiveRef.current) {
                geminiInterimActiveRef.current = false;
              }
              flushGeminiTurn(true);
              geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
              return;
            }
            if (parsed.kind === 'go_away') {
              // Server is shutting the session down; close and reconnect if still recording.
              try {
                socket.close(1000, 'goaway');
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
            sendSetup();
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
            // Unexpected close (120s inactivity timeout, network drop, token expiry):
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
                  next.onopen = () => {
                    try {
                      next.send(
                        JSON.stringify(
                          buildGeminiSetupMessage({
                            model: data.model || model,
                            customVocabulary: parseVocabulary(data.vocabulary ?? geminiVocabularyRef.current),
                          })
                        )
                      );
                    } catch {
                      // ignore
                    }
                  };
                  next.onmessage = async (msgEv) => {
                    const text = await decodeGeminiWsPayload(msgEv.data);
                    if (!text) return;
                    const p = parseGeminiServerMessage(text);
                    if (p.kind === 'setup_complete') {
                      geminiReadyRef.current = true;
                      geminiReconnectAttemptsRef.current = 0;
                      setGeminiStatus('ready');
                      const pending = geminiPendingChunksRef.current;
                      geminiPendingChunksRef.current = [];
                      geminiPendingSamplesRef.current = 0;
                      for (const chunk of pending) {
                        if (next.readyState === WebSocket.OPEN) {
                          try {
                            next.send(JSON.stringify(buildGeminiAudioMessage(chunk)));
                          } catch {
                            // ignore
                          }
                        }
                      }
                    } else if (p.kind === 'interim_transcript' && p.text) {
                      if (!geminiInterimActiveRef.current) {
                        geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
                      }
                      geminiInterimActiveRef.current = true;
                      setInterimText(p.text.trim());
                    } else if (p.kind === 'final_transcript' && p.text) {
                      const startMs = geminiTurnStartRef.current;
                      geminiInterimActiveRef.current = false;
                      geminiTurnTextRef.current = '';
                      setInterimText('');
                      void persistSegment(targetNoteId, p.text.trim(), startMs);
                      geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
                    } else if (p.kind === 'turn_complete') {
                      geminiInterimActiveRef.current = false;
                      flushGeminiTurn(true);
                      geminiTurnStartRef.current = Math.max(0, Date.now() - startedAtRef.current);
                    }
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
          let lastSpeakingState = false;

          processor.onaudioprocess = (ev) => {
            if (!shouldKeepRecordingRef.current) return;
            const input = ev.inputBuffer.getChannelData(0);
            let sumSq = 0;
            for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
            const rms = Math.sqrt(sumSq / input.length);
            const now = Date.now();
            if (now - lastMeterUpdate > 110) {
              lastMeterUpdate = now;
              setAudioLevel(Math.min(100, Math.round(rms * 500)));
            }
            const isVoice = rms >= 0.008;
            if (isVoice !== lastSpeakingState) {
              lastSpeakingState = isVoice;
              setSpeaking(isVoice);
            }

            const pcm16k = resampleTo16k(input, nativeRate);
            if (geminiReadyRef.current) {
              sendAudioFrame(pcm16k);
            } else {
              // Buffer up to ~5 seconds of audio while the socket/setup completes.
              geminiPendingChunksRef.current.push(pcm16k);
              geminiPendingSamplesRef.current += pcm16k.length;
              while (
                geminiPendingSamplesRef.current > TARGET_SAMPLE_RATE * 5 &&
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
          return;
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
          return;
        }
      }

      // ── Browser engine (Web Speech API): instant word-by-word dictation ──
      // Used for microphone input in Chromium-based browsers. Meeting/tab audio
      // and browsers without SpeechRecognition fall back to the local Whisper worker.
      const SpeechRecognitionCtor = getSpeechRecognitionCtor();
      const useBrowserEngine = engine === 'browser' && chosenSource === 'mic' && Boolean(SpeechRecognitionCtor);

      if (useBrowserEngine && SpeechRecognitionCtor) {
        try {
          // Lightweight mic level meter (separate from the recognizer's own capture)
          let meterStream: MediaStream | null = null;
          try {
            meterStream = await navigator.mediaDevices.getUserMedia({
              audio: noiseCleanup
                ? { noiseSuppression: true, echoCancellation: true, autoGainControl: true }
                : true,
            });
            streamsRef.current.push(meterStream);
            const meterCtx = new AudioContext();
            if (meterCtx.state === 'suspended') await meterCtx.resume();
            audioCtxRef.current = meterCtx;
            const meterSource = meterCtx.createMediaStreamSource(meterStream);
            const meterProcessor = meterCtx.createScriptProcessor(4096, 1, 1);
            const meterSink = meterCtx.createGain();
            meterSink.gain.value = 0;
            let lastMeterUpdate = 0;
            meterProcessor.onaudioprocess = (ev) => {
              if (!shouldKeepRecordingRef.current) return;
              const input = ev.inputBuffer.getChannelData(0);
              let sumSq = 0;
              for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
              const rms = Math.sqrt(sumSq / input.length);
              const now = Date.now();
              if (now - lastMeterUpdate > 110) {
                lastMeterUpdate = now;
                setAudioLevel(Math.min(100, Math.round(rms * 500)));
              }
            };
            meterSource.connect(meterProcessor);
            meterProcessor.connect(meterSink);
            meterSink.connect(meterCtx.destination);
            processorRef.current = meterProcessor;
          } catch {
            // Meter is optional; recognition can still proceed.
          }

          const recognition = new SpeechRecognitionCtor();
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.lang = languageRef.current || 'en-US';
          recognition.maxAlternatives = 1;

          const resultStartRef = new Map<number, number>();
          wantListeningRef.current = true;
          browserErrorCountRef.current = 0;

          const scheduleRestart = () => {
            if (!wantListeningRef.current || !shouldKeepRecordingRef.current) return;
            if (browserRestartTimerRef.current) clearTimeout(browserRestartTimerRef.current);
            browserRestartTimerRef.current = setTimeout(() => {
              browserRestartTimerRef.current = null;
              if (!wantListeningRef.current || !shouldKeepRecordingRef.current) return;
              try {
                recognition.start();
              } catch {
                // Engine may still be finishing; try once more shortly.
                browserRestartTimerRef.current = setTimeout(() => {
                  if (!wantListeningRef.current || !shouldKeepRecordingRef.current) return;
                  try {
                    recognition.start();
                  } catch {
                    // give up silently; user can restart
                  }
                }, 500);
              }
            }, 250);
          };

          recognition.onstart = () => {
            browserErrorCountRef.current = 0;
          };

          recognition.onspeechstart = () => setSpeaking(true);
          recognition.onspeechend = () => setSpeaking(false);

          recognition.onresult = (event) => {
            let interim = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
              const result = event.results[i];
              const transcript = result[0]?.transcript ?? '';
              if (!resultStartRef.has(i)) {
                resultStartRef.set(i, Math.max(0, Date.now() - startedAtRef.current));
              }
              if (result.isFinal) {
                const startMs = resultStartRef.get(i) ?? Math.max(0, Date.now() - startedAtRef.current);
                resultStartRef.delete(i);
                const finalText = transcript.trim();
                if (finalText) {
                  void persistSegment(targetNoteId, finalText, startMs);
                }
              } else {
                interim += transcript;
              }
            }
            setInterimText(interim.trim());
          };

          recognition.onerror = (event) => {
            const code = event.error;
            if (code === 'no-speech' || code === 'aborted') {
              return; // benign; onend will restart if still listening
            }
            if (code === 'not-allowed' || code === 'service-not-allowed') {
              wantListeningRef.current = false;
              shouldKeepRecordingRef.current = false;
              onToast(
                'Speech recognition permission denied or unavailable. Allow microphone access, or switch to the Local Whisper engine.'
              );
              return;
            }
            if (code === 'audio-capture') {
              wantListeningRef.current = false;
              shouldKeepRecordingRef.current = false;
              onToast('No microphone was found for speech recognition.');
              return;
            }
            if (code === 'language-not-supported') {
              wantListeningRef.current = false;
              shouldKeepRecordingRef.current = false;
              onToast('This language is not supported by browser speech recognition. Try English (US) or the Local Whisper engine.');
              return;
            }
            if (code === 'network') {
              browserErrorCountRef.current += 1;
              if (browserErrorCountRef.current > 3) {
                wantListeningRef.current = false;
                shouldKeepRecordingRef.current = false;
                onToast('Browser speech recognition lost its network connection. Switch to the Local Whisper engine for offline use.');
              }
            }
          };

          recognition.onend = () => {
            if (wantListeningRef.current && shouldKeepRecordingRef.current) {
              scheduleRestart();
            }
          };

          recognitionRef.current = recognition;
          recognition.start();

          recordingNoteIdRef.current = targetNoteId;
          setRecordingNoteId(targetNoteId);
          setMode('speech');
          setRecording(true);
          timerRef.current = setInterval(() => {
            setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
          }, 1000);
          onToast('Live transcription active (browser speech engine).');
          return;
        } catch (err) {
          wantListeningRef.current = false;
          shouldKeepRecordingRef.current = false;
          cleanupStreams();
          onToast(
            `Could not start browser speech recognition${err instanceof Error ? `: ${err.message}` : '.'}`
          );
          return;
        }
      }

      // Warm up the local Whisper Web Worker immediately in parallel with permission prompt
      const worker = ensureWorker();
      if (modelStatus === 'idle' || modelStatus === 'error') {
        setModelStatus('loading');
        worker.postMessage({ type: 'preload' });
      }

      if (chosenSource === 'meeting' && engine === 'browser') {
        onToast('Meeting/tab audio uses the Local Whisper engine.');
      }

      try {
        const audioCtx = new AudioContext();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
        }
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
            onToast(
              'No tab audio was shared. Pick a Browser Tab and turn ON "Also share tab audio" (or Share System Audio).'
            );
            return;
          }

          const tabAudioOnly = new MediaStream(tabAudioTracks);
          audioCtx.createMediaStreamSource(tabAudioOnly).connect(mixer);

          // Optionally mix microphone so both sides of the call are transcribed live
          try {
            const micStream = await navigator.mediaDevices.getUserMedia({
              audio: noiseCleanup
                ? {
                    noiseSuppression: true,
                    echoCancellation: true,
                    autoGainControl: true,
                  }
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
              ? {
                  noiseSuppression: true,
                  echoCancellation: true,
                  autoGainControl: true,
                }
              : true,
          });
          streamsRef.current.push(micStream);
          audioCtx.createMediaStreamSource(micStream).connect(mixer);
        }

        // Optional audio archival if user disabled auto-delete raw audio
        const autoDeleteRaw =
          typeof window !== 'undefined'
            ? window.localStorage.getItem('folio:auto-delete-audio') !== 'false'
            : true;

        if (!autoDeleteRaw) {
          const recDest = audioCtx.createMediaStreamDestination();
          mixer.connect(recDest);
          const preferredMime = pickSupportedAudioMimeType();
          const recorder = preferredMime
            ? new MediaRecorder(recDest.stream, { mimeType: preferredMime })
            : new MediaRecorder(recDest.stream);
          audioChunksRef.current = [];
          recorder.ondataavailable = (ev) => {
            if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
          };
          recorder.onstop = async () => {
            const durationMs = Math.max(0, Date.now() - startedAtRef.current);
            cleanupStreams();
            const blob = new Blob(audioChunksRef.current, {
              type: recorder.mimeType || preferredMime || 'audio/webm',
            });
            if (blob.size > 0) {
              setUploading(true);
              try {
                const audioForm = new FormData();
                audioForm.append('audio', blob, 'recording.webm');
                audioForm.append('durationMs', String(durationMs));
                const audioRes = await fetch(`/api/notes/${targetNoteId}/audio`, {
                  method: 'POST',
                  body: audioForm,
                });
                if (audioRes.ok) {
                  onAudioSaved?.(targetNoteId);
                }
              } finally {
                setUploading(false);
              }
            }
          };
          mediaRecorderRef.current = recorder;
          recorder.start(1000);
        }

        // Continuous zero-drop PCM capture -> 16kHz VAD chunker -> Local Whisper Worker
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        const silentSink = audioCtx.createGain();
        silentSink.gain.value = 0;

        const nativeRate = audioCtx.sampleRate;
        let lastMeterUpdate = 0;
        let lastSpeakingState = false;

        processor.onaudioprocess = (ev) => {
          if (!shouldKeepRecordingRef.current) return;
          const input = ev.inputBuffer.getChannelData(0);

          // Compute RMS energy for VAD & live meter
          let sumSq = 0;
          for (let i = 0; i < input.length; i++) {
            sumSq += input[i] * input[i];
          }
          const rms = Math.sqrt(sumSq / input.length);
          const now = Date.now();

          // Adaptive threshold based on a slow-moving noise floor (tracked only while not speaking)
          if (!isSpeakingRef.current) {
            const nf = noiseFloorRef.current;
            const next = nf * 0.995 + rms * 0.005;
            noiseFloorRef.current = Math.min(0.04, Math.max(0.0005, next));
          }
          const threshold = Math.min(
            VAD_MAX_THRESHOLD,
            Math.max(VAD_MIN_THRESHOLD, noiseFloorRef.current * VAD_NOISE_MULTIPLIER)
          );
          const isVoice = rms >= threshold;

          if (now - lastMeterUpdate > 110) {
            lastMeterUpdate = now;
            setAudioLevel(Math.min(100, Math.round(rms * 500)));
          }
          if (isVoice !== lastSpeakingState) {
            lastSpeakingState = isVoice;
            setSpeaking(isVoice);
          }

          const pcm16k = resampleTo16k(input, nativeRate);

          if (isVoice) {
            lastVoiceAtRef.current = now;
            if (!isSpeakingRef.current) {
              isSpeakingRef.current = true;
              utteranceStartMsRef.current = Math.max(0, now - startedAtRef.current);
              if (preRollRef.current.length > 0) {
                speechChunksRef.current.push(preRollRef.current);
                speechSampleCountRef.current += preRollRef.current.length;
                preRollRef.current = new Float32Array(0);
              }
            }
            speechChunksRef.current.push(pcm16k);
            speechSampleCountRef.current += pcm16k.length;

            // Flush long continuous speech every ~4s so live transcript keeps streaming
            const utteranceMs = (speechSampleCountRef.current / TARGET_SAMPLE_RATE) * 1000;
            if (utteranceMs >= MAX_UTTERANCE_MS) {
              flushSpeechBuffer(targetNoteId, false);
            }
          } else if (isSpeakingRef.current) {
            speechChunksRef.current.push(pcm16k);
            speechSampleCountRef.current += pcm16k.length;
            const silenceMs = now - lastVoiceAtRef.current;
            const utteranceMs = (speechSampleCountRef.current / TARGET_SAMPLE_RATE) * 1000;
            if (silenceMs >= SILENCE_FLUSH_MS || utteranceMs >= MAX_UTTERANCE_MS) {
              flushSpeechBuffer(targetNoteId, false);
            }
          } else {
            // Maintain a 350ms pre-roll ring buffer so the first syllable is never clipped
            const combined = concatFloat32([preRollRef.current, pcm16k]);
            preRollRef.current =
              combined.length > PRE_ROLL_SAMPLES
                ? combined.slice(combined.length - PRE_ROLL_SAMPLES)
                : combined;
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

        onToast(
          chosenSource === 'meeting'
            ? 'Live tab transcription active (Local Whisper) — speaks directly into transcript.'
            : 'Live mic transcription active (Local Whisper).'
        );
      } catch (err) {
        shouldKeepRecordingRef.current = false;
        cleanupStreams();
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError') {
          onToast(
            chosenSource === 'meeting'
              ? 'Tab capture cancelled. Pick a browser tab and enable "Also share tab audio".'
              : 'Microphone permission denied. Allow microphone access in your browser.'
          );
        } else {
          onToast(
            `Could not start live transcription${err instanceof Error ? `: ${err.message}` : '.'}`
          );
        }
      }
    },
    [
      audioSource,
      cleanupGemini,
      cleanupStreams,
      engine,
      ensureWorker,
      flushSpeechBuffer,
      modelStatus,
      noiseCleanup,
      onAudioSaved,
      onToast,
      persistSegment,
      recording,
      stop,
    ]
  );

  useEffect(() => {
    return () => {
      shouldKeepRecordingRef.current = false;
      wantListeningRef.current = false;
      stopTimer();
      cleanupGemini();
      if (browserRestartTimerRef.current) {
        clearTimeout(browserRestartTimerRef.current);
        browserRestartTimerRef.current = null;
      }
      if (recognitionRef.current) {
        const rec = recognitionRef.current;
        recognitionRef.current = null;
        try {
          rec.onend = null;
          rec.abort();
        } catch {
          // ignore
        }
      }
      cleanupStreams();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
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
    engine,
    setEngine,
    browserSupported,
    geminiConfigured,
    geminiStatus,
    geminiModel,
    language,
    setLanguage,
    stripFillers,
    setStripFillers,
    noiseCleanup,
    setNoiseCleanup,
    interimText,
    speaking,
    elapsedSec,
    audioLevel,
    uploading,
    modelStatus,
    modelProgress,
    modelBackend,
    modelName,
    pendingChunks,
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
