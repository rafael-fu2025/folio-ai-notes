import { describe, expect, it } from 'vitest';
import {
  cleanGeminiKeys,
  DEFAULT_GEMINI_TRANSCRIBE_MODEL,
  getGeminiApiKeys,
  maskTranscriptionConfig,
  mergeTranscriptionConfig,
  normalizeGeminiModel,
  parseVocabulary,
  type TranscriptionConfig,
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
      geminiApiKeys: [],
      geminiModel: 'gemini-transcribe-live-1',
      geminiTtsModel: 'gemini-2.5-flash-preview-tts',
      geminiVoice: 'Kore',
      vocabulary: 'Folio',
    });
    expect(masked.configured).toBe(true);
    expect(masked.hasGeminiApiKey).toBe(true);
    expect(masked.geminiApiKeyHint).toBe('…1234');
    expect(masked.backupKeyCount).toBe(0);
    expect(masked.keyCount).toBe(1);
    expect(masked.geminiTtsModel).toBe('gemini-2.5-flash-preview-tts');
    expect(masked.geminiVoice).toBe('Kore');
    expect(JSON.stringify(masked)).not.toContain('AIzaSySecretKey1234');
  });

  it('masks backup keys and reports backup/key counts without leaking secrets', () => {
    const masked = maskTranscriptionConfig({
      geminiApiKey: 'AIzaSyPrimaryKey1234',
      geminiApiKeys: ['AIzaSyBackupKeyOne5678', 'AIzaSyBackupKeyTwo9012'],
      geminiModel: 'gemini-transcribe-live-1',
      geminiTtsModel: 'gemini-2.5-flash-preview-tts',
      geminiVoice: 'Puck',
      vocabulary: '',
    });
    expect(masked.configured).toBe(true);
    expect(masked.hasGeminiApiKey).toBe(true);
    expect(masked.geminiApiKeyHint).toBe('…1234');
    expect(masked.backupKeyCount).toBe(2);
    expect(masked.backupKeyHints).toEqual(['…5678', '…9012']);
    expect(masked.keyCount).toBe(3);
    const serialized = JSON.stringify(masked);
    expect(serialized).not.toContain('AIzaSyPrimaryKey1234');
    expect(serialized).not.toContain('AIzaSyBackupKeyOne5678');
    expect(serialized).not.toContain('AIzaSyBackupKeyTwo9012');
  });

  it('cleans backup keys by trimming, dropping empties, the primary key and duplicates', () => {
    expect(cleanGeminiKeys([' a ', 'a', 'b', '', 'primary'], 'primary')).toEqual(['a', 'b']);
    expect(cleanGeminiKeys(undefined)).toEqual([]);
    expect(cleanGeminiKeys(['  ', ''])).toEqual([]);
  });

  it('orders candidate keys primary-first, unique and without empties', () => {
    expect(
      getGeminiApiKeys({
        geminiApiKey: ' p ',
        geminiApiKeys: ['', 'b1', 'p', 'b2', 'b1', '  '],
      })
    ).toEqual(['p', 'b1', 'b2']);
    expect(getGeminiApiKeys({ geminiApiKey: '', geminiApiKeys: ['b1'] })).toEqual(['b1']);
    expect(getGeminiApiKeys({ geminiApiKey: '   ', geminiApiKeys: [] })).toEqual([]);
  });

  it('merges settings while preserving stored secrets and backups', () => {
    const existing: TranscriptionConfig = {
      geminiApiKey: 'stored-key',
      geminiApiKeys: ['backup-1', 'backup-2'],
      geminiKeyStrategy: 'failover',
      geminiModel: 'gemini-transcribe-live-1',
      geminiTtsModel: 'gemini-2.5-flash-preview-tts',
      geminiVoice: 'Kore',
      fishApiKey: '',
      fishApiKeys: [],
      fishKeyStrategy: 'failover',
      fishModel: 's1',
      fishReferenceId: '',
      elevenlabsApiKey: '',
      elevenlabsApiKeys: [],
      elevenlabsKeyStrategy: 'failover',
      elevenlabsVoiceId: '21m00Tcm4TlvDq8ikWAM',
      elevenlabsModelId: 'eleven_multilingual_v2',
      ttsProviderOrder: ['gemini', 'fish', 'elevenlabs'],
      vocabulary: 'Folio',
    };

    // Omitted fields preserve stored primary + backups + strategies
    expect(mergeTranscriptionConfig({ geminiModel: 'gemini-transcribe-live-1' }, existing)).toEqual(
      existing
    );

    // Updating strategies preserves stored secrets
    expect(
      mergeTranscriptionConfig(
        {
          geminiKeyStrategy: 'round_robin',
          fishKeyStrategy: 'sticky',
          elevenlabsKeyStrategy: 'least_used',
        },
        existing
      )
    ).toMatchObject({
      geminiKeyStrategy: 'round_robin',
      fishKeyStrategy: 'sticky',
      elevenlabsKeyStrategy: 'least_used',
      geminiApiKey: 'stored-key',
    });

    // Replacing the primary dedupes it out of the stored backups
    expect(mergeTranscriptionConfig({ geminiApiKey: 'backup-1' }, existing)).toEqual({
      ...existing,
      geminiApiKey: 'backup-1',
      geminiApiKeys: ['backup-2'],
    });

    // Non-empty backup list appends to stored backups (deduped)
    expect(
      mergeTranscriptionConfig({ geminiApiKeys: ['new-1', ' new-2 ', 'new-1', ''] }, existing)
        .geminiApiKeys
    ).toEqual(['backup-1', 'backup-2', 'new-1', 'new-2']);

    // Clear + new list replaces stored backups
    expect(
      mergeTranscriptionConfig(
        { clearGeminiApiKeys: true, geminiApiKeys: ['new-1', ' new-2 ', 'new-1', ''] },
        existing
      ).geminiApiKeys
    ).toEqual(['new-1', 'new-2']);

    // Removing a single stored backup key by index while appending another
    expect(
      mergeTranscriptionConfig(
        { removeGeminiBackupIndices: [0], geminiApiKeys: ['new-3'] },
        existing
      ).geminiApiKeys
    ).toEqual(['backup-2', 'new-3']);

    // Empty array keeps stored backups
    expect(mergeTranscriptionConfig({ geminiApiKeys: [] }, existing).geminiApiKeys).toEqual([
      'backup-1',
      'backup-2',
    ]);

    // Explicit clear flags
    expect(mergeTranscriptionConfig({ clearGeminiApiKeys: true }, existing)).toEqual({
      ...existing,
      geminiApiKey: 'stored-key',
      geminiApiKeys: [],
    });
    expect(mergeTranscriptionConfig({ clearGeminiApiKey: true }, existing)).toEqual({
      ...existing,
      geminiApiKey: '',
      geminiApiKeys: ['backup-1', 'backup-2'],
    });

    // Blank primary keeps stored key
    expect(mergeTranscriptionConfig({ geminiApiKey: '   ' }, existing).geminiApiKey).toBe(
      'stored-key'
    );

    expect(mergeTranscriptionConfig({ vocabulary: 'A, B' }, existing).vocabulary).toBe('A, B');
    expect(
      mergeTranscriptionConfig(
        { geminiTtsModel: 'gemini-3.1-flash-tts-preview', geminiVoice: 'Puck' },
        existing
      )
    ).toMatchObject({
      geminiTtsModel: 'gemini-3.1-flash-tts-preview',
      geminiVoice: 'Puck',
    });
    expect(
      mergeTranscriptionConfig({ geminiTtsModel: 'bad model!', geminiVoice: 'bad voice!' }, existing)
    ).toMatchObject({
      geminiTtsModel: 'gemini-2.5-flash-preview-tts',
      geminiVoice: 'Kore',
    });
  });
});
