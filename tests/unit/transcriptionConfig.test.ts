import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GEMINI_TRANSCRIBE_MODEL,
  maskTranscriptionConfig,
  mergeTranscriptionConfig,
  normalizeGeminiModel,
  parseVocabulary,
} from '@/lib/transcriptionConfig';

describe('transcriptionConfig helpers', () => {
  it('normalizes model names with a safe default', () => {
    expect(normalizeGeminiModel('')).toBe(DEFAULT_GEMINI_TRANSCRIBE_MODEL);
    expect(normalizeGeminiModel('gemini-transcribe-live-1')).toBe('gemini-transcribe-live-1');
    expect(normalizeGeminiModel('bad model name!')).toBe(DEFAULT_GEMINI_TRANSCRIBE_MODEL);
    expect(normalizeGeminiModel('x'.repeat(120))).toBe(DEFAULT_GEMINI_TRANSCRIBE_MODEL);
  });

  it('parses and dedupes vocabulary', () => {
    expect(parseVocabulary('Folio, Kubernetes\nfolio,  BigQuery ,,')).toEqual([
      'Folio',
      'Kubernetes',
      'BigQuery',
    ]);
    expect(parseVocabulary('')).toEqual([]);
  });

  it('masks the Gemini key and reports configured state', () => {
    const masked = maskTranscriptionConfig({
      geminiApiKey: 'AIzaSySecretKey1234',
      geminiModel: 'gemini-transcribe-live-1',
      vocabulary: 'Folio',
    });
    expect(masked.configured).toBe(true);
    expect(masked.hasGeminiApiKey).toBe(true);
    expect(masked.geminiApiKeyHint).toBe('…1234');
    expect(JSON.stringify(masked)).not.toContain('AIzaSySecretKey1234');
  });

  it('merges settings while preserving stored secrets', () => {
    const existing = {
      geminiApiKey: 'stored-key',
      geminiModel: 'gemini-transcribe-live-1',
      vocabulary: 'Folio',
    };
    expect(mergeTranscriptionConfig({ geminiModel: 'gemini-transcribe-live-1' }, existing)).toEqual(existing);
    expect(mergeTranscriptionConfig({ geminiApiKey: ' new-key ' }, existing).geminiApiKey).toBe('new-key');
    expect(mergeTranscriptionConfig({ clearGeminiApiKey: true }, existing).geminiApiKey).toBe('');
    expect(mergeTranscriptionConfig({ vocabulary: 'A, B' }, existing).vocabulary).toBe('A, B');
  });
});
