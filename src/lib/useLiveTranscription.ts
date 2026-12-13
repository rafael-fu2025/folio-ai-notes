'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { TranscriptSegment } from '@/lib/types';

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [index: number]: { transcript: string };
    };
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export type AudioSourceMode = 'mic' | 'meeting';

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

function cleanFillerWords(input: string): string {
  const cleaned = input
    .replace(/\b(um+|uh+|erm+|hmm+)\b[,.]?\s*/gi, '')
    .replace(/\b(you know|i mean)\b[,.]?\s*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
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
  const [uploading, setUploading] = useState(false);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const consecutiveErrorsRef = useRef<number>(0);
  const latestInterimRef = useRef<string>('');
  const lastSavedRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamsRef = useRef<MediaStream[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeNoteIdRef = useRef<string | null>(noteId);
  const shouldKeepRecordingRef = useRef(false);
  const speakerRef = useRef<string>(speakerLabel);
  const languageRef = useRef<string>(language);
  const stripFillersRef = useRef<boolean>(stripFillers);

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
  }, []);

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const cleanupStreams = useCallback(() => {
    for (const s of streamsRef.current) {
      s.getTracks().forEach((t) => t.stop());
    }
    streamsRef.current = [];
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }, []);

  const persistSegment = useCallback(
    async (targetNoteId: string, text: string, startMs: number) => {
      const processed = stripFillersRef.current ? cleanFillerWords(text) : text.trim();
      if (!processed) return;
      const now = Date.now();
      if (
        lastSavedRef.current.text.toLowerCase() === processed.toLowerCase() &&
        now - lastSavedRef.current.at < 2000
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
        // ignore transient network errors during live capture
      }
    },
    [onSegmentsSaved]
  );

  const transcribeMeetingBlob = useCallback(
    async (targetNoteId: string, blob: Blob, durationMs: number) => {
      setUploading(true);
      try {
        const autoDeleteRaw =
          typeof window !== 'undefined'
            ? window.localStorage.getItem('folio:auto-delete-audio') !== 'false'
            : true;

        if (!autoDeleteRaw) {
          const audioForm = new FormData();
          audioForm.append('audio', blob, 'meeting.webm');
          audioForm.append('durationMs', String(durationMs));
          const audioRes = await fetch(`/api/notes/${targetNoteId}/audio`, {
            method: 'POST',
            body: audioForm,
          });
          if (audioRes.ok) {
            onAudioSaved?.(targetNoteId);
          }
        }

        const form = new FormData();
        form.append('file', blob, 'meeting.webm');
        form.append('speaker', speakerRef.current || 'Meeting');
        const res = await fetch(`/api/notes/${targetNoteId}/transcript`, {
          method: 'POST',
          body: form,
        });
        const data = (await res.json()) as { segments?: TranscriptSegment[]; error?: string };
        if (!res.ok) {
          onToast(
            data.error ||
              'Could not transcribe meeting audio. Ask your admin to configure an audio-capable AI endpoint.'
          );
        } else if (data.segments?.length) {
          onSegmentsSaved(targetNoteId, data.segments);
          onToast(
            autoDeleteRaw
              ? `Transcribed ${data.segments.length} segment(s) and cleared raw audio.`
              : `Saved audio and transcribed ${data.segments.length} segment(s).`
          );
        }
      } catch {
        onToast('Could not reach transcription endpoint.');
      } finally {
        setUploading(false);
      }
    },
    [onAudioSaved, onSegmentsSaved, onToast]
  );

  const stop = useCallback(() => {
    const targetNoteId = activeNoteIdRef.current;
    const pendingInterim = latestInterimRef.current.trim();

    shouldKeepRecordingRef.current = false;
    clearRestartTimer();
    stopTimer();
    setRecording(false);
    setInterimText('');
    latestInterimRef.current = '';

    if (pendingInterim && targetNoteId) {
      const startMs = Math.max(0, Date.now() - startedAtRef.current);
      void persistSegment(targetNoteId, pendingInterim, startMs);
    }

    if (recognitionRef.current) {
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // ignore
      }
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
    setMode(null);
  }, [cleanupStreams, clearRestartTimer, persistSegment, stopTimer]);

  const spawnSpeechRecognition = useCallback(
    (SpeechCtor: SpeechRecognitionCtor, targetNoteId: string) => {
      if (!shouldKeepRecordingRef.current) return;

      const recognition = new SpeechCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = languageRef.current || navigator.language || 'en-US';

      recognition.onresult = (event) => {
        consecutiveErrorsRef.current = 0;
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const transcript = res[0]?.transcript || '';
          if (res.isFinal) {
            const startMs = Math.max(0, Date.now() - startedAtRef.current);
            void persistSegment(targetNoteId, transcript, startMs);
          } else {
            interim += transcript;
          }
        }
        const trimmedInterim = interim.trim();
        latestInterimRef.current = trimmedInterim;
        setInterimText(trimmedInterim);
      };

      recognition.onerror = (ev) => {
        const err = ev.error || '';
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          onToast('Microphone permission denied. Allow microphone access in your browser.');
          stop();
          return;
        }
        if (err === 'no-speech' || err === 'aborted') {
          return;
        }
        consecutiveErrorsRef.current += 1;
        if (consecutiveErrorsRef.current >= 5) {
          onToast(
            `Live transcription interrupted (${err || 'speech service unavailable'}). Click Transcribe to resume.`
          );
          stop();
        }
      };

      recognition.onend = () => {
        const leftover = latestInterimRef.current.trim();
        if (leftover) {
          latestInterimRef.current = '';
          setInterimText('');
          const startMs = Math.max(0, Date.now() - startedAtRef.current);
          void persistSegment(targetNoteId, leftover, startMs);
        }

        if (!shouldKeepRecordingRef.current || recognitionRef.current !== recognition) {
          return;
        }

        const delayMs = consecutiveErrorsRef.current > 0 ? 1000 : 180;
        clearRestartTimer();
        restartTimerRef.current = setTimeout(() => {
          if (shouldKeepRecordingRef.current) {
            spawnSpeechRecognition(SpeechCtor, targetNoteId);
          }
        }, delayMs);
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
      } catch {
        clearRestartTimer();
        restartTimerRef.current = setTimeout(() => {
          if (shouldKeepRecordingRef.current) {
            spawnSpeechRecognition(SpeechCtor, targetNoteId);
          }
        }, 400);
      }
    },
    [clearRestartTimer, onToast, persistSegment, stop]
  );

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
      consecutiveErrorsRef.current = 0;
      latestInterimRef.current = '';
      setInterimText('');
      shouldKeepRecordingRef.current = true;

      if (chosenSource === 'meeting') {
        try {
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            audio: true,
            video: true,
          });
          streamsRef.current.push(displayStream);

          const audioCtx = new AudioContext();
          audioCtxRef.current = audioCtx;
          const dest = audioCtx.createMediaStreamDestination();

          if (displayStream.getAudioTracks().length > 0) {
            audioCtx.createMediaStreamSource(displayStream).connect(dest);
          }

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
            audioCtx.createMediaStreamSource(micStream).connect(dest);
          } catch {
            // Mic optional when capturing tab audio
          }

          const recorder = new MediaRecorder(dest.stream);
          chunksRef.current = [];
          recorder.ondataavailable = (ev) => {
            if (ev.data.size > 0) chunksRef.current.push(ev.data);
          };
          recorder.onstop = () => {
            const durationMs = Math.max(0, Date.now() - startedAtRef.current);
            cleanupStreams();
            const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
            if (blob.size > 0) {
              void transcribeMeetingBlob(targetNoteId, blob, durationMs);
            }
          };

          displayStream.getVideoTracks()[0]?.addEventListener('ended', () => {
            if (shouldKeepRecordingRef.current) stop();
          });

          mediaRecorderRef.current = recorder;
          recorder.start(1000);
          setMode('audio');
          setRecording(true);
          timerRef.current = setInterval(() => {
            setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
          }, 1000);
          onToast('Quietly capturing meeting tab audio — click Stop when finished to transcribe.');
        } catch {
          shouldKeepRecordingRef.current = false;
          cleanupStreams();
          onToast('Screen/tab audio permission was cancelled or unavailable.');
        }
        return;
      }

      const win = window as unknown as {
        SpeechRecognition?: SpeechRecognitionCtor;
        webkitSpeechRecognition?: SpeechRecognitionCtor;
      };
      const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;

      if (!SpeechCtor) {
        shouldKeepRecordingRef.current = false;
        onToast(
          'Live speech-to-text is not supported in this browser. Try Chrome, Edge, or import a transcript file.'
        );
        return;
      }

      setMode('speech');
      setRecording(true);
      timerRef.current = setInterval(() => {
        setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }, 1000);
      spawnSpeechRecognition(SpeechCtor, targetNoteId);
      onToast('Live transcription started — speak into your microphone.');
    },
    [
      audioSource,
      cleanupStreams,
      noiseCleanup,
      onToast,
      recording,
      spawnSpeechRecognition,
      stop,
      transcribeMeetingBlob,
    ]
  );

  useEffect(() => {
    return () => {
      shouldKeepRecordingRef.current = false;
      clearRestartTimer();
      stopTimer();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      cleanupStreams();
    };
  }, [cleanupStreams, clearRestartTimer, stopTimer]);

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
    uploading,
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
