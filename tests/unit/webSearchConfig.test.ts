import { describe, expect, it } from 'vitest';
import {
  cleanSerperKeys,
  getSerperKeys,
  maskWebSearchConfig,
  mergeWebSearchConfig,
  serperKeyFormatError,
  type WebSearchConfig,
} from '@/lib/webSearchConfig';

const KEY_A = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const KEY_B = 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3';
const KEY_C = 'c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';

describe('serperKeyFormatError', () => {
  it('accepts a plausible Serper key', () => {
    expect(serperKeyFormatError(KEY_A)).toBeNull();
  });

  it('rejects a key from another provider with a specific hint', () => {
    // The real-world mistake: a Groq key (gsk_…) pasted into the Serper field.
    const msg = serperKeyFormatError('gsk_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKl');
    expect(msg).toMatch(/Groq/);
    expect(msg).toMatch(/not a Serper key/);
    expect(serperKeyFormatError('sk-proj-abcdefghijklmnopqrstuvwxyz0123456789')).toMatch(/OpenAI/);
    expect(serperKeyFormatError('AIzaSyD-abcdefghijklmnopqrstuvwxyz0123456')).toMatch(/Google/);
  });

  it('rejects empty, whitespace and malformed keys', () => {
    expect(serperKeyFormatError('')).toMatch(/Enter a Serper API key/);
    expect(serperKeyFormatError('   ')).toMatch(/Enter a Serper API key/);
    expect(serperKeyFormatError('abc def')).toMatch(/spaces/);
    expect(serperKeyFormatError('short')).toMatch(/does not look like/);
    expect(serperKeyFormatError('x'.repeat(101))).toMatch(/does not look like/);
    expect(serperKeyFormatError('bad!key@chars')).toMatch(/does not look like/);
  });
});

describe('Serper key lists', () => {
  it('cleans backups by trimming, dropping empties, the primary and duplicates', () => {
    expect(cleanSerperKeys([' a ', 'a', 'b', '', 'primary'], 'primary')).toEqual(['a', 'b']);
    expect(cleanSerperKeys(undefined)).toEqual([]);
    expect(cleanSerperKeys(['  ', ''])).toEqual([]);
  });

  it('orders candidate keys primary-first, unique and without empties', () => {
    expect(getSerperKeys({ serperApiKey: ' p ', serperApiKeys: ['', 'b1', 'p', 'b2', 'b1', '  '] })).toEqual([
      'p',
      'b1',
      'b2',
    ]);
    expect(getSerperKeys({ serperApiKey: '', serperApiKeys: ['b1'] })).toEqual(['b1']);
    expect(getSerperKeys({ serperApiKey: '   ', serperApiKeys: [] })).toEqual([]);
  });
});

describe('webSearchConfig helpers', () => {
  it('masks the primary key and reports counts without leaking secrets', () => {
    const masked = maskWebSearchConfig({ serperApiKey: KEY_A, serperApiKeys: [KEY_B, KEY_C] });
    expect(masked.configured).toBe(true);
    expect(masked.hasSerperApiKey).toBe(true);
    expect(masked.serperApiKeyHint).toBe(`…${KEY_A.slice(-4)}`);
    expect(masked.backupKeyCount).toBe(2);
    expect(masked.backupKeyHints).toEqual([`…${KEY_B.slice(-4)}`, `…${KEY_C.slice(-4)}`]);
    expect(masked.keyCount).toBe(3);
    expect(masked.source).toBe('admin');
    expect(masked.keyWarning).toBeNull();
    const serialized = JSON.stringify(masked);
    expect(serialized).not.toContain(KEY_A);
    expect(serialized).not.toContain(KEY_B);
    expect(serialized).not.toContain(KEY_C);
  });

  it('flags a stored key that clearly belongs to another provider (primary or backup)', () => {
    const groq = 'gsk_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKl';
    expect(maskWebSearchConfig({ serperApiKey: groq, serperApiKeys: [] }).keyWarning).toMatch(/Groq/);
    const asBackup = maskWebSearchConfig({ serperApiKey: KEY_A, serperApiKeys: [groq] });
    expect(asBackup.keyWarning).toMatch(/Groq/);
    expect(JSON.stringify(asBackup)).not.toContain('gsk_AbCdEfGhIjKlMnOp');
  });

  it('reports unconfigured when no key is stored and no env fallback is set', () => {
    const prev = process.env.SERPER_API_KEY;
    delete process.env.SERPER_API_KEY;
    try {
      const masked = maskWebSearchConfig({ serperApiKey: '', serperApiKeys: [] });
      expect(masked.configured).toBe(false);
      expect(masked.hasSerperApiKey).toBe(false);
      expect(masked.serperApiKeyHint).toBeNull();
      expect(masked.backupKeyCount).toBe(0);
      expect(masked.keyCount).toBe(0);
      expect(masked.source).toBe('none');
      expect(masked.keyWarning).toBeNull();
    } finally {
      if (prev !== undefined) process.env.SERPER_API_KEY = prev;
    }
  });

  it('falls back to SERPER_API_KEY from the environment', () => {
    const prev = process.env.SERPER_API_KEY;
    process.env.SERPER_API_KEY = 'env-serper-key-9876';
    try {
      const masked = maskWebSearchConfig({ serperApiKey: '', serperApiKeys: [] });
      expect(masked.configured).toBe(true);
      expect(masked.hasSerperApiKey).toBe(true);
      expect(masked.serperApiKeyHint).toBe('…9876');
      expect(masked.source).toBe('env');
    } finally {
      if (prev === undefined) delete process.env.SERPER_API_KEY;
      else process.env.SERPER_API_KEY = prev;
    }
  });

  it('merges settings while preserving stored primary + backups', () => {
    const existing: WebSearchConfig = { serperApiKey: 'stored-key', serperApiKeys: ['backup-1', 'backup-2'] };

    // Omitted fields preserve stored primary + backups
    expect(mergeWebSearchConfig({}, existing)).toEqual(existing);

    // Replacing the primary dedupes it out of the stored backups
    expect(mergeWebSearchConfig({ serperApiKey: 'backup-1' }, existing)).toEqual({
      serperApiKey: 'backup-1',
      serperApiKeys: ['backup-2'],
    });

    // Non-empty backup list appends to stored backups (deduped)
    expect(
      mergeWebSearchConfig({ serperApiKeys: ['new-1', ' new-2 ', 'new-1', ''] }, existing).serperApiKeys
    ).toEqual(['backup-1', 'backup-2', 'new-1', 'new-2']);

    // Clear + new list replaces stored backups
    expect(
      mergeWebSearchConfig(
        { clearSerperApiKeys: true, serperApiKeys: ['new-1', 'new-2'] },
        existing
      ).serperApiKeys
    ).toEqual(['new-1', 'new-2']);

    // Removing one stored backup key by index while appending another
    expect(
      mergeWebSearchConfig(
        { removeSerperBackupIndices: [1], serperApiKeys: ['new-3'] },
        existing
      ).serperApiKeys
    ).toEqual(['backup-1', 'new-3']);

    // Empty array keeps stored backups
    expect(mergeWebSearchConfig({ serperApiKeys: [] }, existing).serperApiKeys).toEqual([
      'backup-1',
      'backup-2',
    ]);

    // Explicit clear flags
    expect(mergeWebSearchConfig({ clearSerperApiKeys: true }, existing)).toEqual({
      serperApiKey: 'stored-key',
      serperApiKeys: [],
    });
    expect(mergeWebSearchConfig({ clearSerperApiKey: true }, existing)).toEqual({
      serperApiKey: '',
      serperApiKeys: ['backup-1', 'backup-2'],
    });

    // Blank primary keeps stored key
    expect(mergeWebSearchConfig({ serperApiKey: '   ' }, existing).serperApiKey).toBe('stored-key');
  });
});
