import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1';

// Load quantized ONNX Whisper weights from Hugging Face Hub and cache permanently in Browser Cache API
env.allowLocalModels = false;
env.useBrowserCache = true;

const MODEL_ID = 'onnx-community/whisper-tiny';

let transcriberPromise = null;
const jobQueue = [];
let processing = false;

const LANGUAGE_MAP = {
  en: 'english',
  fil: 'tagalog',
  tl: 'tagalog',
  es: 'spanish',
  ja: 'japanese',
  fr: 'french',
  de: 'german',
  ko: 'korean',
  zh: 'chinese',
};

function cleanWhisperArtifacts(raw) {
  const cleaned = String(raw || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:music|applause|laughter|silence|inaudible|blank audio|no speech|sighs?|coughs?)\)/gi, ' ')
    .replace(/♪+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const lower = cleaned.toLowerCase().replace(/[.!?,]/g, '').trim();
  if (
    !lower ||
    lower === 'you' ||
    lower === 'thank you' ||
    lower === 'thanks for watching' ||
    lower === 'thank you for watching' ||
    lower === 'bye' ||
    lower === 'subtitles by' ||
    lower === 'mbc'
  ) {
    return '';
  }

  return cleaned;
}

async function detectWebGpu() {
  try {
    if (!self.navigator || !self.navigator.gpu) return false;
    const adapter = await self.navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function getTranscriber() {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      const hasWebGpu = await detectWebGpu();
      const progressCallback = (info) => {
        if (info && info.status === 'progress' && typeof info.progress === 'number') {
          self.postMessage({
            type: 'progress',
            progress: Math.round(info.progress),
            file: info.file || '',
          });
        }
      };

      if (hasWebGpu) {
        try {
          self.postMessage({ type: 'status', status: 'loading', backend: 'webgpu' });
          const pipe = await pipeline('automatic-speech-recognition', MODEL_ID, {
            device: 'webgpu',
            dtype: {
              encoder_model: 'fp32',
              decoder_model_merged: 'q4',
            },
            progress_callback: progressCallback,
          });
          self.postMessage({ type: 'status', status: 'ready', backend: 'webgpu' });
          return { pipe, backend: 'webgpu' };
        } catch {
          // Fall back cleanly to WASM if WebGPU driver rejects a shader
        }
      }

      self.postMessage({ type: 'status', status: 'loading', backend: 'wasm' });
      const pipe = await pipeline('automatic-speech-recognition', MODEL_ID, {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: progressCallback,
      });
      self.postMessage({ type: 'status', status: 'ready', backend: 'wasm' });
      return { pipe, backend: 'wasm' };
    })().catch((err) => {
      transcriberPromise = null;
      throw err;
    });
  }
  return transcriberPromise;
}

async function drainQueue() {
  if (processing) return;
  processing = true;
  try {
    const { pipe } = await getTranscriber();
    while (jobQueue.length > 0) {
      const job = jobQueue.shift();
      const langCode = (job.language || 'en').split('-')[0].toLowerCase();
      const whisperLang = LANGUAGE_MAP[langCode] || 'english';

      try {
        const output = await pipe(job.audio, {
          language: whisperLang,
          task: 'transcribe',
          chunk_length_s: 30,
          stride_length_s: 5,
          return_timestamps: false,
        });
        const rawText = Array.isArray(output)
          ? output.map((o) => (o && o.text) || '').join(' ')
          : (output && output.text) || '';
        const text = cleanWhisperArtifacts(rawText);
        self.postMessage({
          type: 'result',
          id: job.id,
          noteId: job.noteId,
          startMs: job.startMs,
          text,
        });
      } catch (err) {
        self.postMessage({
          type: 'job_error',
          id: job.id,
          error: err instanceof Error ? err.message : 'Whisper inference failed.',
        });
      }
    }
  } catch (err) {
    jobQueue.length = 0;
    self.postMessage({
      type: 'error',
      error: err instanceof Error ? err.message : 'Could not load local Whisper model.',
    });
  } finally {
    processing = false;
  }
}

self.onmessage = (ev) => {
  const data = ev.data;
  if (!data) return;

  if (data.type === 'preload') {
    void getTranscriber().catch((err) => {
      self.postMessage({
        type: 'error',
        error: err instanceof Error ? err.message : 'Could not load local Whisper model.',
      });
    });
    return;
  }

  if (data.type === 'transcribe') {
    jobQueue.push({
      id: data.id,
      noteId: data.noteId,
      startMs: data.startMs,
      language: data.language,
      audio: data.audio,
    });
    void drainQueue();
  }
};
