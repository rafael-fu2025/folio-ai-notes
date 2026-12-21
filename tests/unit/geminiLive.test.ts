import { describe, expect, it } from 'vitest';
import {
  buildEphemeralTokenBody,
  buildGeminiAudioMessage,
  buildGeminiLiveWsUrl,
  buildGeminiSetupMessage,
  bytesToBase64,
  decodeGeminiWsPayload,
  float32ToInt16,
  mergeTranscriptFragment,
  parseGeminiServerMessage,
} from '@/lib/geminiLive';

describe('geminiLive helpers', () => {
  it('builds constrained WebSocket URL with encoded token', () => {
    const url = buildGeminiLiveWsUrl('tok+en/with=chars');
    expect(url).toContain('BidiGenerateContentConstrained?access_token=tok%2Ben%2Fwith%3Dchars');
  });

  it('builds setup message with model prefix and optional vocabulary', () => {
    const msg = buildGeminiSetupMessage({ model: 'gemini-transcribe-live-1', customVocabulary: ['Folio', ' ', 'Kubernetes'] });
    expect(msg).toEqual({
      setup: {
        model: 'models/gemini-transcribe-live-1',
        inputAudioTranscription: { customVocabulary: ['Folio', 'Kubernetes'] },
      },
    });
    const msg2 = buildGeminiSetupMessage({ model: 'models/gemini-transcribe-live-1' });
    expect((msg2.setup as Record<string, unknown>).model).toBe('models/gemini-transcribe-live-1');
    expect((msg2.setup as Record<string, unknown>).inputAudioTranscription).toEqual({});
  });

  it('converts Float32 PCM to little-endian Int16 with clamping', () => {
    const out = float32ToInt16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
    expect(Array.from(out)).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
  });

  it('base64 encodes bytes and builds realtimeInput audio frame', () => {
    expect(bytesToBase64(new Uint8Array([0x68, 0x69]))).toBe('aGk=');
    const frame = buildGeminiAudioMessage(new Float32Array([0, 0]));
    const audio = (frame.realtimeInput as { audio: { data: string; mimeType: string } }).audio;
    expect(audio.mimeType).toBe('audio/pcm;rate=16000');
    expect(typeof audio.data).toBe('string');
    expect(audio.data.length).toBeGreaterThan(0);
  });

  it('parses server messages', () => {
    expect(parseGeminiServerMessage(JSON.stringify({ setupComplete: {} })).kind).toBe('setup_complete');
    expect(
      parseGeminiServerMessage(JSON.stringify({ serverContent: { inputTranscription: { text: 'hello' } } }))
    ).toEqual({ kind: 'final_transcript', text: 'hello' });
    expect(
      parseGeminiServerMessage(
        JSON.stringify({ serverContent: { interimInputTranscription: { text: 'hel' } } })
      )
    ).toEqual({ kind: 'interim_transcript', text: 'hel' });
    expect(
      parseGeminiServerMessage(JSON.stringify({ serverContent: { turnComplete: true } })).kind
    ).toBe('turn_complete');
    expect(
      parseGeminiServerMessage(JSON.stringify({ serverContent: { generationComplete: true } })).kind
    ).toBe('turn_complete');
    expect(parseGeminiServerMessage(JSON.stringify({ goAway: { timeLeft: '10s' } })).kind).toBe('go_away');
    expect(
      parseGeminiServerMessage(JSON.stringify({ error: { message: 'bad' } }))
    ).toEqual({ kind: 'error', error: 'bad' });
    expect(parseGeminiServerMessage('not json').kind).toBe('other');
    expect(parseGeminiServerMessage(JSON.stringify({ serverContent: {} })).kind).toBe('other');
  });

  it('merges incremental and cumulative transcript fragments', () => {
    expect(mergeTranscriptFragment('', 'hello')).toBe('hello');
    expect(mergeTranscriptFragment('hello', ' world')).toBe('hello world');
    expect(mergeTranscriptFragment('hello', 'hello world')).toBe('hello world');
    expect(mergeTranscriptFragment('hello world', 'world')).toBe('hello world');
  });

  it('builds ephemeral token body with model prefix', () => {
    const body = buildEphemeralTokenBody({
      uses: 1,
      expireTime: '2026-12-21T23:00:00.000Z',
      newSessionExpireTime: '2026-12-21T22:30:00.000Z',
      model: 'gemini-transcribe-live-1',
    });
    expect(body).toEqual({
      uses: 1,
      expireTime: '2026-12-21T23:00:00.000Z',
      newSessionExpireTime: '2026-12-21T22:30:00.000Z',
      bidiGenerateContentSetup: { model: 'models/gemini-transcribe-live-1' },
    });
  });

  it('decodes string, ArrayBuffer, typed-array and Blob payloads (Gemini sends binary frames)', async () => {
    const json = JSON.stringify({ setupComplete: {} });
    expect(await decodeGeminiWsPayload(json)).toBe(json);
    const bytes = new TextEncoder().encode(json);
    expect(await decodeGeminiWsPayload(bytes.buffer)).toBe(json);
    expect(await decodeGeminiWsPayload(bytes)).toBe(json);
    expect(await decodeGeminiWsPayload(new Blob([json]))).toBe(json);
    expect(await decodeGeminiWsPayload(123)).toBeNull();
    expect(await decodeGeminiWsPayload(null)).toBeNull();
  });
});
