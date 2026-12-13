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
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export type AudioSourceMode = 'mic' | 'meeting';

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
  const [interimText, setInterimText] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [uploading, setUploading] = useState(false);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamsRef = useRef<MediaStream[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeNoteIdRef = useRef<string | null>(noteId);
  const shouldKeepRecordingRef = useRef(false);
  const speakerRef = useRef<string>(speakerLabel);

  useEffect(() => {
    activeNoteIdRef.current = noteId;
  }, [noteId]);

  useEffect(() => {
    speakerRef.current = speakerLabel || 'You';
  }, [speakerLabel]);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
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
      const clean = text.trim();
      if (!clean) return;
      try {
        const res = await fetch(`/api/notes/${targetNoteId}/transcript`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            speaker: speakerRef.current || 'You',
            startMs,
            text: clean,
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

  const uploadAudioRecording = useCallback(
    async (targetNoteId: string, blob: Blob, durationMs: number, transcribeWithWhisper: boolean) => {
      setUploading(true);
      try {
        // 1. Persist audio recording for click-to-jump playback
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

        // 2. If running in audio-only/meeting mode, also send to Whisper transcription endpoint
        if (transcribeWithWhisper) {
          const form = new FormData();
          form.append('audio', blob, 'recording.webm');
          form.append('speaker', speakerRef.current || 'Meeting');
          const res = await fetch(`/api/notes/${targetNoteId}/transcript`, {
            method: 'POST',
            body: form,
          });
          const data = await res.json();
          if (!res.ok) {
            onToast(data.error || 'Audio saved, but transcription endpoint was unavailable.');
          } else if (data.segments?.length) {
            onSegmentsSaved(targetNoteId, data.segments);
            onToast(`Saved audio and transcribed ${data.segments.length} segment(s).`);
          }
        } else if (audioRes.ok) {
          onToast('Recording saved to note.');
        }
      } catch {
        onToast('Could not upload recorded audio.');
      } finally {
        setUploading(false);
      }
    },
    [onAudioSaved, onSegmentsSaved, onToast]
  );

  const stop = useCallback(() => {
    shouldKeepRecordingRef.current = false;
    stopTimer();
    setRecording(false);
    setInterimText('');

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
        cleanupStreams();
      }
    } else {
      cleanupStreams();
    }
    setMode(null);
  }, [cleanupStreams, stopTimer]);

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
      shouldKeepRecordingRef.current = true;

      // Meeting / Tab Audio capture (mixes display/tab audio + mic via AudioContext)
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
            const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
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
            const durationMs = Date.now() - startedAtRef.current;
            cleanupStreams();
            const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
            if (blob.size > 0) {
              void uploadAudioRecording(targetNoteId, blob, durationMs, true);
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
          onToast('Recording meeting audio (tab + mic). Stop when finished to save & transcribe.');
        } catch {
          shouldKeepRecordingRef.current = false;
          cleanupStreams();
          onToast('Screen/tab audio permission was cancelled or unavailable.');
        }
        return;
      }

      // Mic mode: use Web Speech API for live streaming text + parallel MediaRecorder to save playback audio
      const win = window as unknown as {
        SpeechRecognition?: SpeechRecognitionCtor;
        webkitSpeechRecognition?: SpeechRecognitionCtor;
      };
      const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;

      // Start parallel mic recording for saved playback if allowed
      let hasMicRecorder = false;
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        streamsRef.current.push(micStream);
        const recorder = new MediaRecorder(micStream);
        chunksRef.current = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunksRef.current.push(ev.data);
        };
        recorder.onstop = () => {
          const durationMs = Date.now() - startedAtRef.current;
          cleanupStreams();
          const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
          if (blob.size > 0) {
            void uploadAudioRecording(targetNoteId, blob, durationMs, !SpeechCtor);
          }
        };
        mediaRecorderRef.current = recorder;
        recorder.start(1000);
        hasMicRecorder = true;
      } catch {
        // Proceed with Web Speech API even if MediaRecorder isn't available
      }

      if (SpeechCtor) {
        try {
          const recognition = new SpeechCtor();
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.lang = navigator.language || 'en-US';

          recognition.onresult = (event) => {
            let interim = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
              const res = event.results[i];
              const transcript = res[0]?.transcript || '';
              if (res.isFinal) {
                const startMs = Date.now() - startedAtRef.current;
                void persistSegment(targetNoteId, transcript, startMs);
              } else {
                interim += transcript;
              }
            }
            setInterimText(interim.trim());
          };

          recognition.onerror = (ev) => {
            if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
              onToast('Microphone permission denied. Allow mic access in your browser.');
              stop();
            }
          };

          recognition.onend = () => {
            if (shouldKeepRecordingRef.current && recognitionRef.current === recognition) {
              try {
                recognition.start();
              } catch {
                // ignore restart race
              }
            }
          };

          recognitionRef.current = recognition;
          recognition.start();
          setMode('speech');
          setRecording(true);
          timerRef.current = setInterval(() => {
            setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
          }, 1000);
          onToast('Live transcription started — speak into your microphone.');
          return;
        } catch {
          // Fall through to audio-only mode if recorder started
        }
      }

      if (hasMicRecorder) {
        setMode('audio');
        setRecording(true);
        timerRef.current = setInterval(() => {
          setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
        }, 1000);
        onToast('Recording audio — stop when finished to save and transcribe.');
      } else {
        shouldKeepRecordingRef.current = false;
        onToast('Microphone access failed. Check browser permissions.');
      }
    },
    [audioSource, cleanupStreams, onToast, persistSegment, recording, stop, uploadAudioRecording]
  );

  useEffect(() => {
    return () => {
      shouldKeepRecordingRef.current = false;
      stopTimer();
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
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
    interimText,
    elapsedSec,
    uploading,
    start,
    stop,
    toggle: () => (recording ? stop() : start()),
  };
}
