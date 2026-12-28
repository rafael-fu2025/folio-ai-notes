import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GEMINI_TTS_MODEL,
  DEFAULT_GEMINI_VOICE,
  GEMINI_TTS_VOICES,
  buildGeminiTtsRequest,
  normalizeGeminiTtsModel,
  normalizeGeminiVoice,
  parseGeminiTtsResponse,
  pcm16ToWav,
} from '@/lib/geminiTts';
import { aiStudyTtsSchema, transcriptionConfigSchema } from '@/lib/validation';

describe('Gemini TTS helpers', () => {
  it('normalizes model names and voices with safe defaults', () => {
    expect(normalizeGeminiTtsModel('')).toBe(DEFAULT_GEMINI_TTS_MODEL);
    expect(normalizeGeminiTtsModel('gemini-3.1-flash-tts-preview')).toBe(
      'gemini-3.1-flash-tts-preview'
    );
    expect(normalizeGeminiTtsModel('bad model!')).toBe(DEFAULT_GEMINI_TTS_MODEL);
    expect(normalizeGeminiVoice('')).toBe(DEFAULT_GEMINI_VOICE);
    expect(normalizeGeminiVoice('Puck')).toBe('Puck');
    expect(normalizeGeminiVoice('not a voice!')).toBe(DEFAULT_GEMINI_VOICE);
    expect(GEMINI_TTS_VOICES).toContain(DEFAULT_GEMINI_VOICE);
  });

  it('builds an audio generateContent request with the selected voice', () => {
    const req = buildGeminiTtsRequest('Hello learners.', 'Puck') as {
      contents: Array<{ parts: Array<{ text: string }> }>;
      generationConfig: {
        responseModalities: string[];
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } };
      };
    };
    expect(req.contents[0].parts[0].text).toContain('Hello learners.');
    expect(req.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(
      req.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName
    ).toBe('Puck');
  });

  it('wraps raw PCM in a valid WAV container', () => {
    const pcm = Buffer.from([0x01, 0x02, 0x03, 0x04]);
    const wav = pcm16ToWav(pcm, 24000, 1);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.readUInt32LE(40)).toBe(4);
    expect(wav.subarray(44).equals(pcm)).toBe(true);
  });

  it('parses Gemini inline PCM audio into a playable WAV', () => {
    const pcm = Buffer.from([1, 2, 3, 4, 5, 6]);
    const parsed = parseGeminiTtsResponse({
      candidates: [
        {
          content: {
            parts: [
              { text: 'ignored' },
              {
                inlineData: {
                  mimeType: 'audio/L16;codec=pcm;rate=24000',
                  data: pcm.toString('base64'),
                },
              },
            ],
          },
        },
      ],
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.mimeType).toBe('audio/wav');
    expect(parsed!.audio.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(parsed!.audio.readUInt32LE(24)).toBe(24000);
    expect(parsed!.audio.subarray(44).equals(pcm)).toBe(true);
  });

  it('returns already-encoded WAV bytes unchanged and rejects missing audio', () => {
    const wav = pcm16ToWav(Buffer.from([9, 9]));
    const parsed = parseGeminiTtsResponse({
      candidates: [{ content: { parts: [{ inline_data: { mime_type: 'audio/wav', data: wav.toString('base64') } }] } }],
    });
    expect(parsed?.mimeType).toBe('audio/wav');
    expect(parsed?.audio.equals(wav)).toBe(true);
    expect(parseGeminiTtsResponse({ candidates: [{ content: { parts: [{ text: 'no audio' }] } }] })).toBeNull();
    expect(parseGeminiTtsResponse(null)).toBeNull();
  });

  it('validates TTS request and transcription settings schemas', () => {
    expect(aiStudyTtsSchema.safeParse({ text: 'Hello' }).success).toBe(true);
    expect(aiStudyTtsSchema.safeParse({ text: '   ' }).success).toBe(false);
    expect(aiStudyTtsSchema.safeParse({ text: 'x'.repeat(8001) }).success).toBe(false);
    expect(
      transcriptionConfigSchema.safeParse({
        geminiTtsModel: 'gemini-2.5-flash-preview-tts',
        geminiVoice: 'Kore',
      }).success
    ).toBe(true);
  });
});
