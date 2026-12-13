'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { TranscriptSegment } from '@/lib/types';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface Options {
  noteId: string | null;
  onSegmentsSaved: (noteId: string, segments: TranscriptSegment[]) => void;
  onToast: (msg: string) => void;
}

export function useLiveTranscription({ noteId, onSegmentsSaved, onToast }: Options) {
  const [isRecording, setIsRecording] = useState(false);
  const [mode, setMode] = useState<'speech' | 'audio' | null>(null);
  const [interimText, setInterimText] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const activeNoteIdRef = useRef<string | null>(noteId);
  const manualStopRef = useRef<boolean>(false);

  useEffect(() => {
    activeNoteIdRef.current = noteId;
  }, [noteId]);

  useEffect(() => {
    if (!isRecording) return;
    const id = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 500);
    return () => clearInterval(id);
  }, [isRecording]);

  const formatElapsed = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const stop = useCallback(() => {
    manualStopRef.current = true;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
    setMode(null);
    setInterimText('');
  }, []);

  const start = useCallback(async () => {
    if (!activeNoteIdRef.current) {
      onToast('Select or create a note before transcribing.');
      return;
    }
    const targetNoteId = activeNoteIdRef.current;
    manualStopRef.current = false;
    startedAtRef.current = Date.now();
    setElapsedSec(0);
    setInterimText('');

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (SpeechRec) {
      try {
        const rec = new SpeechRec();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = navigator.language || 'en-US';

        rec.onresult = (event) => {
          let interim = '';
          const finals: string[] = [];
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            const text = res[0]?.transcript?.trim() || '';
            if (!text) continue;
            if (res.isFinal) finals.push(text);
            else interim += (interim ? ' ' : '') + text;
          }
          setInterimText(interim);

          if (finals.length > 0) {
            const elapsed = Math.floor((Date.now() - startedAtRef.current) / 1000);
            const time = formatElapsed(elapsed);
            const joined = finals.join(' ').trim();
            if (!joined) return;

            void fetch(`/api/notes/${targetNoteId}/transcript`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                segments: [{ speaker: 'You', time, text: joined }],
              }),
            })
              .then((r) => r.json())
              .then((data: { segments?: TranscriptSegment[] }) => {
                if (data.segments?.length) {
                  onSegmentsSaved(targetNoteId, data.segments);
                }
              })
              .catch(() => {
                onToast('Failed to save transcript segment to PostgreSQL');
              });
          }
        };

        rec.onerror = (ev) => {
          if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
            onToast('Microphone permission denied.');
            stop();
          } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
            onToast(`Speech recognition error: ${ev.error}`);
          }
        };

        rec.onend = () => {
          if (!manualStopRef.current && recognitionRef.current === rec) {
            try {
              rec.start();
            } catch {
              setIsRecording(false);
              setMode(null);
            }
          }
        };

        recognitionRef.current = rec;
        rec.start();
        setIsRecording(true);
        setMode('speech');
        onToast('Live transcription started');
        return;
      } catch {
        // Fall through to MediaRecorder
      }
    }

    // Fallback: record real audio via MediaRecorder and send to /api/notes/[id]/transcript (Whisper)
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onToast('Microphone capture is not supported in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        chunksRef.current = [];
        if (blob.size === 0) return;

        onToast('Uploading recording for transcription...');
        const form = new FormData();
        form.append('file', blob, `recording-${Date.now()}.webm`);
        try {
          const res = await fetch(`/api/notes/${targetNoteId}/transcript`, {
            method: 'POST',
            body: form,
          });
          const data = (await res.json()) as { segments?: TranscriptSegment[]; error?: string };
          if (!res.ok || !data.segments) {
            onToast(data.error || 'Audio transcription failed');
          } else {
            onSegmentsSaved(targetNoteId, data.segments);
            onToast(`Transcribed ${data.segments.length} segment(s)`);
          }
        } catch {
          onToast('Failed to upload recorded audio');
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      setMode('audio');
      onToast('Recording audio — click Stop to transcribe');
    } catch {
      onToast('Microphone access was blocked.');
    }
  }, [onSegmentsSaved, onToast, stop]);

  useEffect(() => {
    return () => {
      manualStopRef.current = true;
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
    };
  }, []);

  return {
    isRecording,
    mode,
    interimText,
    elapsedFormatted: formatElapsed(elapsedSec),
    start,
    stop,
    toggle: () => (isRecording ? stop() : void start()),
  };
}
