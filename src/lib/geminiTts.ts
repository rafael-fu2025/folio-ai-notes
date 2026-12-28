import { isGeminiAuthFailoverError } from './geminiLive';
import {
  DEFAULT_GEMINI_TTS_MODEL,
  DEFAULT_GEMINI_VOICE,
  GEMINI_TTS_VOICES,
  normalizeGeminiTtsModel,
  normalizeGeminiVoice,
} from './geminiTtsOptions';

/**
 * Gemini text-to-speech helpers for Study Mode audio overviews.
 *
 * Uses the same Gemini API keys configured for live transcription. The REST
 * endpoint is generateContent with responseModalities: ["AUDIO"]; Gemini
 * returns raw 16-bit PCM (usually 24 kHz mono) which we wrap in a WAV header so
 * browsers can play it with a normal <audio> element.
 */

export const GEMINI_TTS_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
export {
  DEFAULT_GEMINI_TTS_MODEL,
  DEFAULT_GEMINI_VOICE,
  GEMINI_TTS_VOICES,
  normalizeGeminiTtsModel,
  normalizeGeminiVoice,
};

export function buildGeminiTtsRequest(
  text: string,
  voice: string
): Record<string, unknown> {
  const cleanVoice = normalizeGeminiVoice(voice);
  return {
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `Read the following study overview aloud in a clear, warm, natural voice, exactly as written:\n\n${text}`,
          },
        ],
      },
    ],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: cleanVoice },
        },
      },
    },
  };
}

/** Wrap 16-bit little-endian PCM samples in a standard RIFF/WAVE container. */
export function pcm16ToWav(pcm: Buffer, sampleRate = 24000, channels = 1): Buffer {
  const dataSize = pcm.length;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // audio format = PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28); // byte rate
  header.writeUInt16LE(channels * 2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcm]);
}

function findInlineAudio(node: unknown): { data: string; mimeType: string } | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findInlineAudio(item);
      if (found) return found;
    }
    return null;
  }
  const rec = node as Record<string, unknown>;
  const inline = rec.inlineData ?? rec.inline_data;
  if (inline && typeof inline === 'object') {
    const dataRec = inline as { data?: unknown; mimeType?: unknown; mime_type?: unknown };
    if (typeof dataRec.data === 'string' && dataRec.data.length > 0) {
      const mimeType =
        typeof dataRec.mimeType === 'string'
          ? dataRec.mimeType
          : typeof dataRec.mime_type === 'string'
          ? dataRec.mime_type
          : '';
      return { data: dataRec.data, mimeType };
    }
  }
  for (const value of Object.values(rec)) {
    const found = findInlineAudio(value);
    if (found) return found;
  }
  return null;
}

export interface GeminiTtsAudio {
  audio: Buffer;
  mimeType: string;
}

/** Extract playable audio bytes from a Gemini generateContent response. */
export function parseGeminiTtsResponse(data: unknown): GeminiTtsAudio | null {
  const found = findInlineAudio(data);
  if (!found) return null;
  let audio: Buffer;
  try {
    audio = Buffer.from(found.data, 'base64');
  } catch {
    return null;
  }
  if (!audio.length) return null;
  const mime = found.mimeType.toLowerCase();
  if (mime.includes('pcm') || mime.includes('l16')) {
    const rateMatch = mime.match(/rate=(\d+)/i);
    const parsedRate = rateMatch ? Number(rateMatch[1]) : 24000;
    const sampleRate =
      Number.isFinite(parsedRate) && parsedRate >= 8000 && parsedRate <= 96000
        ? parsedRate
        : 24000;
    return { audio: pcm16ToWav(audio, sampleRate), mimeType: 'audio/wav' };
  }
  if (mime.includes('wav') || audio.subarray(0, 4).toString('ascii') === 'RIFF') {
    return { audio, mimeType: 'audio/wav' };
  }
  if (mime) return { audio, mimeType: mime };
  // Unknown mime: raw PCM is the documented Gemini TTS default.
  return { audio: pcm16ToWav(audio, 24000), mimeType: 'audio/wav' };
}

export function isGeminiTtsFailoverError(status: number, upstreamMessage?: string | null): boolean {
  return isGeminiAuthFailoverError(status, upstreamMessage);
}
