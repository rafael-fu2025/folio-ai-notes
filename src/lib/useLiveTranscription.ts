'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { TranscriptSegment } from '@/lib/types';

export type AudioSourceMode = 'mic' | 'meeting';
export type WhisperModelStatus = 'idle' | 'loading' | 'ready' | 'error';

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
const VAD_RMS_THRESHOLD = 0.011;
const MIN_SPEECH_MS = 550;
const SILENCE_FLUSH_MS = 750;
const MAX_UTTERANCE_MS = 9500;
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
  onSegmentsSaved: (noteId: string, segments: TranscriptSegment[]) => void;
  onAudioSaved?: (noteId: string) => void;
  onToast: (msg: string) => void;
}

export function useLiveTranscription({
  noteId,
  speakerLabel = 'You',
  onSegmentsSaved,
  onAudioSaved,
  onToast,
}: Options) {
  const [recording, setRecording] = useState(false);
  const [mode, setMode] = useState<'speech' | 'audio' | null>(null);
  const [audioSource, setAudioSource] = useState<AudioSourceMode>('mic');
  const [language, setLanguage] = useState<string>('en-US');
  const [stripFillers, setStripFillers] = useState<boolean>(true);
  const [noiseCleanup, setNoiseCleanup] = useState<boolean>(true);
  const [interimText, setInterimText] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [modelStatus, setModelStatus] = useState<WhisperModelStatus>('idle');
  const [modelProgress, setModelProgress] = useState(0);
  const [modelBackend, setModelBackend] = useState<'webgpu' | 'wasm' | null>(null);
  const [pendingChunks, setPendingChunks] = useState(0);

  const workerRef = useRef<Worker | null>(null);
  const streamsRef = useRef<MediaStream[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeNoteIdRef = useRef<string | null>(noteId);
  const shouldKeepRecordingRef = useRef(false);
  const speakerRef = useRef<string>(speakerLabel);
  const languageRef = useRef<string>(language);
  const stripFillersRef = useRef<boolean>(stripFillers);
  const lastSavedRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });

  // VAD utterance buffer refs (16kHz mono PCM)
  const preRollRef = useRef<Float32Array>(new Float32Array(0));
  const speechChunksRef = useRef<Float32Array[]>([]);
  const speechSampleCountRef = useRef<number>(0);
  const isSpeakingRef = useRef<boolean>(false);
  const utteranceStartMsRef = useRef<number>(0);
  const lastVoiceAtRef = useRef<number>(0);

  useEffect(() => {
    activeNoteIdRef.current = noteId;
  }, [noteId]);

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
  }, []);

  const persistSegment = useCallback(
    async (targetNoteId: string, text: string, startMs: number) => {
      const processed = stripFillersRef.current ? cleanFillerWords(text) : text.trim();
      if (!processed) return;
      const now = Date.now();
      if (
        lastSavedRef.current.text.toLowerCase() === processed.toLowerCase() &&
        now - lastSavedRef.current.at < 2500
      ) {
        return;
      }
      lastSavedRef.current = { text: processed, at: now };

      try {
        const res = await fetch(`/api/notes/${targetNoteId}/transcript`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            segments: [
              {
                speaker: speakerRef.current || 'You',
                startMs,
                text: processed,
              },
            ],
          }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { segments?: TranscriptSegment[] };
        if (data.segments && data.segments.length > 0) {
          onSegmentsSaved(targetNoteId, data.segments);
        }
      } catch {
        // ignore transient network errors
      }
    },
    [onSegmentsSaved]
  );

  const ensureWorker = useCallback(() => {
    if (workerRef.current) return workerRef.current;
    const worker = new Worker('/workers/whisper-worker.mjs', {
      type: 'module',
    });

    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as
        | { type: 'status'; status: 'loading' | 'ready'; backend?: 'webgpu' | 'wasm' }
        | { type: 'progress'; progress: number }
        | { type: 'result'; id: string; noteId: string; startMs: number; text: string }
        | { type: 'job_error'; id: string; error: string }
        | { type: 'error'; error: string };

      if (!msg) return;

      if (msg.type === 'status') {
        setModelStatus(msg.status);
        if (msg.backend) setModelBackend(msg.backend);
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
      } else if (msg.type === 'error') {
        setPendingChunks(0);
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

  const stop = useCallback(() => {
    const targetNoteId = activeNoteIdRef.current;
    shouldKeepRecordingRef.current = false;
    stopTimer();
    setRecording(false);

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
    setMode(null);
  }, [cleanupStreams, flushSpeechBuffer, stopTimer]);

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
      shouldKeepRecordingRef.current = true;

      if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
        shouldKeepRecordingRef.current = false;
        onToast(
          'Audio capture requires localhost or HTTPS. Open Folio at http://localhost:3000.'
        );
        return;
      }

      // Warm up the local Whisper Web Worker immediately in parallel with permission prompt
      const worker = ensureWorker();
      if (modelStatus === 'idle' || modelStatus === 'error') {
        setModelStatus('loading');
        worker.postMessage({ type: 'preload' });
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

          if (now - lastMeterUpdate > 110) {
            lastMeterUpdate = now;
            setAudioLevel(Math.min(100, Math.round(rms * 500)));
          }

          const pcm16k = resampleTo16k(input, nativeRate);

          if (rms >= VAD_RMS_THRESHOLD) {
            lastVoiceAtRef.current = now;
            if (!isSpeakingRef.current) {
              isSpeakingRef.current = true;
              utteranceStartMsRef.current = Math.max(0, now - startedAtRef.current);
              if (preRollRef.current.length > 0) {
                speechChunksRef.current.push(preRollRef.current);
                speechSampleCountRef.current += preRollRef.current.length;
              }
            }
            speechChunksRef.current.push(pcm16k);
            speechSampleCountRef.current += pcm16k.length;

            // Flush long continuous speech every ~9.5s so live transcript keeps streaming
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
      cleanupStreams,
      ensureWorker,
      flushSpeechBuffer,
      modelStatus,
      noiseCleanup,
      onAudioSaved,
      onToast,
      recording,
      stop,
    ]
  );

  useEffect(() => {
    return () => {
      shouldKeepRecordingRef.current = false;
      stopTimer();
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
  }, [cleanupStreams, stopTimer]);

  const elapsedFormatted = `${String(Math.floor(elapsedSec / 60)).padStart(2, '0')}:${String(
    elapsedSec % 60
  ).padStart(2, '0')}`;

  return {
    recording,
    isRecording: recording,
    elapsedFormatted,
    mode,
    audioSource,
    setAudioSource,
    language,
    setLanguage,
    stripFillers,
    setStripFillers,
    noiseCleanup,
    setNoiseCleanup,
    interimText,
    elapsedSec,
    audioLevel,
    uploading,
    modelStatus,
    modelProgress,
    modelBackend,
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
