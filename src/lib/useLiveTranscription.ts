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
  onaudiostart?: (() => void) | null;
  onsoundstart?: (() => void) | null;
  onspeechstart?: (() => void) | null;
  onspeechend?: (() => void) | null;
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

function encodeWav16BitMono(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

async function convertBlobToWav16k(blob: Blob): Promise<{ blob: Blob; filename: string }> {
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const decodeCtx = new AudioContext();
    let decoded: AudioBuffer;
    try {
      decoded = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
    } finally {
      await decodeCtx.close().catch(() => {});
    }

    const targetRate = 16000;
    const frameCount = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offline = new OfflineAudioContext(1, frameCount, targetRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    const mono = rendered.getChannelData(0);
    return { blob: encodeWav16BitMono(mono, targetRate), filename: 'meeting.wav' };
  } catch {
    return { blob, filename: 'meeting.webm' };
  }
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

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechCtorRef = useRef<SpeechRecognitionCtor | null>(null);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchdogTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastActivityAtRef = useRef<number>(0);
  const sessionSpawnedAtRef = useRef<number>(0);
  const lastFinalAtRef = useRef<number>(0);
  const audioStartedRef = useRef<boolean>(false);
  const consecutiveErrorsRef = useRef<number>(0);
  const latestInterimRef = useRef<string>('');
  const lastSavedRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamsRef = useRef<MediaStream[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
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
    if (meterTimerRef.current) {
      clearInterval(meterTimerRef.current);
      meterTimerRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const clearWatchdog = useCallback(() => {
    if (watchdogTimerRef.current) {
      clearInterval(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
  }, []);

  const teardownRecognition = useCallback(() => {
    const rec = recognitionRef.current;
    if (!rec) return;
    recognitionRef.current = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    rec.onaudiostart = null;
    rec.onsoundstart = null;
    rec.onspeechstart = null;
    rec.onspeechend = null;
    try {
      if (typeof rec.abort === 'function') {
        rec.abort();
      } else {
        rec.stop();
      }
    } catch {
      try {
        rec.stop();
      } catch {
        // ignore
      }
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
    async (targetNoteId: string, rawBlob: Blob, durationMs: number) => {
      setUploading(true);
      try {
        const autoDeleteRaw =
          typeof window !== 'undefined'
            ? window.localStorage.getItem('folio:auto-delete-audio') !== 'false'
            : true;

        const { blob: preparedBlob, filename } = await convertBlobToWav16k(rawBlob);

        const saveAudioToNote = async () => {
          const audioForm = new FormData();
          audioForm.append('audio', rawBlob, 'meeting.webm');
          audioForm.append('durationMs', String(durationMs));
          const audioRes = await fetch(`/api/notes/${targetNoteId}/audio`, {
            method: 'POST',
            body: audioForm,
          });
          if (audioRes.ok) {
            onAudioSaved?.(targetNoteId);
            return true;
          }
          return false;
        };

        const form = new FormData();
        form.append('file', preparedBlob, filename);
        form.append('speaker', speakerRef.current || 'Meeting');
        if (languageRef.current) {
          form.append('language', languageRef.current.split('-')[0]);
        }

        const res = await fetch(`/api/notes/${targetNoteId}/transcript`, {
          method: 'POST',
          body: form,
        });
        const data = (await res.json().catch(() => ({}))) as {
          segments?: TranscriptSegment[];
          error?: string;
        };

        if (!res.ok) {
          // Preserve the recorded audio on the note so the meeting isn't lost
          const saved = await saveAudioToNote();
          onToast(
            data.error ||
              (saved
                ? 'Saved tab audio, but transcription failed. Check your AI provider supports audio in Admin.'
                : 'Could not transcribe meeting audio. Ask your admin to configure an audio-capable AI endpoint.')
          );
        } else if (data.segments?.length) {
          if (!autoDeleteRaw) {
            await saveAudioToNote();
          }
          onSegmentsSaved(targetNoteId, data.segments);
          onToast(
            autoDeleteRaw
              ? `Transcribed ${data.segments.length} segment(s) from tab audio.`
              : `Saved audio and transcribed ${data.segments.length} segment(s).`
          );
        } else {
          onToast('No speech was detected in the captured tab audio.');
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
    speechCtorRef.current = null;
    clearRestartTimer();
    clearWatchdog();
    stopTimer();
    setRecording(false);
    setInterimText('');
    latestInterimRef.current = '';

    if (pendingInterim && targetNoteId) {
      const startMs = Math.max(0, Date.now() - startedAtRef.current);
      void persistSegment(targetNoteId, pendingInterim, startMs);
    }

    teardownRecognition();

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
  }, [cleanupStreams, clearRestartTimer, clearWatchdog, persistSegment, stopTimer, teardownRecognition]);

  const spawnSpeechRecognition = useCallback(
    (SpeechCtor: SpeechRecognitionCtor, targetNoteId: string) => {
      if (!shouldKeepRecordingRef.current) return;

      teardownRecognition();
      const now = Date.now();
      sessionSpawnedAtRef.current = now;
      lastActivityAtRef.current = now;
      audioStartedRef.current = false;

      const recognition = new SpeechCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = languageRef.current || navigator.language || 'en-US';

      recognition.onaudiostart = () => {
        audioStartedRef.current = true;
        lastActivityAtRef.current = Date.now();
        consecutiveErrorsRef.current = 0;
      };

      recognition.onsoundstart = () => {
        audioStartedRef.current = true;
        lastActivityAtRef.current = Date.now();
      };

      recognition.onspeechstart = () => {
        audioStartedRef.current = true;
        lastActivityAtRef.current = Date.now();
      };

      recognition.onspeechend = () => {
        lastActivityAtRef.current = Date.now();
      };

      recognition.onresult = (event) => {
        const ts = Date.now();
        audioStartedRef.current = true;
        lastActivityAtRef.current = ts;
        consecutiveErrorsRef.current = 0;
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const transcript = res[0]?.transcript || '';
          if (res.isFinal) {
            lastFinalAtRef.current = ts;
            const startMs = Math.max(0, ts - startedAtRef.current);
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
        if (consecutiveErrorsRef.current >= 8) {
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

        const delayMs =
          consecutiveErrorsRef.current > 0
            ? Math.min(2500, 600 * consecutiveErrorsRef.current)
            : 320;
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
        }, 450);
      }
    },
    [clearRestartTimer, onToast, persistSegment, stop, teardownRecognition]
  );

  const recycleSpeechRecognition = useCallback(
    (targetNoteId: string, delayMs = 350) => {
      const SpeechCtor = speechCtorRef.current;
      if (!shouldKeepRecordingRef.current || !SpeechCtor) return;
      const leftover = latestInterimRef.current.trim();
      if (leftover) {
        latestInterimRef.current = '';
        setInterimText('');
        const startMs = Math.max(0, Date.now() - startedAtRef.current);
        void persistSegment(targetNoteId, leftover, startMs);
      }
      teardownRecognition();
      clearRestartTimer();
      restartTimerRef.current = setTimeout(() => {
        if (shouldKeepRecordingRef.current && speechCtorRef.current) {
          spawnSpeechRecognition(speechCtorRef.current, targetNoteId);
        }
      }, delayMs);
    },
    [clearRestartTimer, persistSegment, spawnSpeechRecognition, teardownRecognition]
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
      setAudioLevel(0);
      consecutiveErrorsRef.current = 0;
      latestInterimRef.current = '';
      setInterimText('');
      shouldKeepRecordingRef.current = true;

      if (chosenSource === 'meeting') {
        if (
          typeof navigator === 'undefined' ||
          !navigator.mediaDevices ||
          typeof navigator.mediaDevices.getDisplayMedia !== 'function'
        ) {
          shouldKeepRecordingRef.current = false;
          onToast(
            'Tab audio capture requires localhost or HTTPS. Open Folio at http://localhost:3000 to record a browser tab.'
          );
          return;
        }

        try {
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
              'No tab audio was shared. Pick a Browser Tab and enable "Also share tab audio" (or Share System Audio).'
            );
            return;
          }

          const audioCtx = new AudioContext();
          if (audioCtx.state === 'suspended') {
            await audioCtx.resume();
          }
          audioCtxRef.current = audioCtx;
          const dest = audioCtx.createMediaStreamDestination();
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;

          const tabAudioOnly = new MediaStream(tabAudioTracks);
          const tabSource = audioCtx.createMediaStreamSource(tabAudioOnly);
          tabSource.connect(dest);
          tabSource.connect(analyser);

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
            const micSource = audioCtx.createMediaStreamSource(micStream);
            micSource.connect(dest);
            micSource.connect(analyser);
          } catch {
            // Mic optional when capturing tab audio
          }

          const preferredMime = pickSupportedAudioMimeType();
          const recorder = preferredMime
            ? new MediaRecorder(dest.stream, { mimeType: preferredMime })
            : new MediaRecorder(dest.stream);

          chunksRef.current = [];
          recorder.ondataavailable = (ev) => {
            if (ev.data.size > 0) chunksRef.current.push(ev.data);
          };
          recorder.onstop = () => {
            const durationMs = Math.max(0, Date.now() - startedAtRef.current);
            cleanupStreams();
            const blob = new Blob(chunksRef.current, {
              type: recorder.mimeType || preferredMime || 'audio/webm',
            });
            if (blob.size > 0) {
              void transcribeMeetingBlob(targetNoteId, blob, durationMs);
            } else {
              onToast('Captured tab audio was empty. Make sure the tab is unmuted and playing audio.');
            }
          };

          const handleTrackEnded = () => {
            if (shouldKeepRecordingRef.current) stop();
          };
          displayStream.getVideoTracks()[0]?.addEventListener('ended', handleTrackEnded);
          tabAudioTracks[0]?.addEventListener('ended', handleTrackEnded);

          const freqData = new Uint8Array(analyser.frequencyBinCount);
          meterTimerRef.current = setInterval(() => {
            analyser.getByteTimeDomainData(freqData);
            let peak = 0;
            for (let i = 0; i < freqData.length; i++) {
              const v = Math.abs(freqData[i] - 128) / 128;
              if (v > peak) peak = v;
            }
            setAudioLevel(Math.min(100, Math.round(peak * 220)));
          }, 150);

          mediaRecorderRef.current = recorder;
          recorder.start(1000);
          setMode('audio');
          setRecording(true);
          timerRef.current = setInterval(() => {
            setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
          }, 1000);
          onToast('Recording tab audio — click Stop when finished to transcribe.');
        } catch (err) {
          shouldKeepRecordingRef.current = false;
          cleanupStreams();
          const name = err instanceof Error ? err.name : '';
          if (name === 'NotAllowedError') {
            onToast('Tab capture was cancelled. Pick a browser tab and enable "Also share tab audio".');
          } else {
            onToast(
              `Could not start tab audio capture${err instanceof Error ? `: ${err.message}` : '.'}`
            );
          }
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

      speechCtorRef.current = SpeechCtor;
      lastFinalAtRef.current = 0;
      setMode('speech');
      setRecording(true);
      timerRef.current = setInterval(() => {
        setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }, 1000);

      // Watchdog: Chrome Web Speech API often stalls silently after a final segment or silence
      clearWatchdog();
      watchdogTimerRef.current = setInterval(() => {
        if (!shouldKeepRecordingRef.current || !speechCtorRef.current) return;
        const now = Date.now();
        const micStartStalled = !audioStartedRef.current && now - sessionSpawnedAtRef.current > 4500;
        const postFinalStalled =
          lastFinalAtRef.current > 0 &&
          now - lastFinalAtRef.current > 7000 &&
          now - lastActivityAtRef.current > 7000 &&
          !latestInterimRef.current;
        const longIdleStalled = now - lastActivityAtRef.current > 14000;

        if (micStartStalled || postFinalStalled || longIdleStalled) {
          lastFinalAtRef.current = 0;
          recycleSpeechRecognition(targetNoteId, 320);
        }
      }, 2500);

      spawnSpeechRecognition(SpeechCtor, targetNoteId);
      onToast('Live transcription started — speak into your microphone.');
    },
    [
      audioSource,
      cleanupStreams,
      clearWatchdog,
      noiseCleanup,
      onToast,
      recording,
      recycleSpeechRecognition,
      spawnSpeechRecognition,
      stop,
      transcribeMeetingBlob,
    ]
  );

  useEffect(() => {
    const onVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        shouldKeepRecordingRef.current &&
        speechCtorRef.current &&
        activeNoteIdRef.current &&
        Date.now() - lastActivityAtRef.current > 5000
      ) {
        recycleSpeechRecognition(activeNoteIdRef.current, 250);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [recycleSpeechRecognition]);

  useEffect(() => {
    return () => {
      shouldKeepRecordingRef.current = false;
      speechCtorRef.current = null;
      clearRestartTimer();
      clearWatchdog();
      stopTimer();
      teardownRecognition();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      cleanupStreams();
    };
  }, [cleanupStreams, clearRestartTimer, clearWatchdog, stopTimer, teardownRecognition]);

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
