import { describe, expect, it } from 'vitest';
import {
  deriveAudioTranscriptionUrl,
  deriveChatCompletionsUrls,
  deriveEmbeddingsUrls,
  getCandidateApiKeys,
  getEmbeddingModel,
  isKeyFailoverError,
} from '@/lib/ai/provider';
import { chunkNoteText, formatVectorLiteral } from '@/lib/ai/rag';

describe('deriveChatCompletionsUrls', () => {
  it('keeps /chat/completions and /api/chat endpoints as-is', () => {
    expect(deriveChatCompletionsUrls('http://localhost:11434/v1/chat/completions')).toEqual([
      'http://localhost:11434/v1/chat/completions',
    ]);
    expect(deriveChatCompletionsUrls('http://localhost:11434/api/chat/')).toEqual([
      'http://localhost:11434/api/chat',
    ]);
  });

  it('maps /responses to its chat/completions sibling (never posting chat body to /responses)', () => {
    expect(deriveChatCompletionsUrls('https://api.example.com/v1/responses')).toEqual([
      'https://api.example.com/v1/chat/completions',
    ]);
    expect(deriveChatCompletionsUrls('https://api.example.com/v1/chat/completions')).toEqual([
      'https://api.example.com/v1/chat/completions',
    ]);
  });

  it('derives candidates from /models, /api/tags, versioned roots, paths and bare origins', () => {
    expect(deriveChatCompletionsUrls('https://api.example.com/v1/models')).toEqual([
      'https://api.example.com/v1/chat/completions',
    ]);
    expect(deriveChatCompletionsUrls('http://localhost:11434/api/tags')).toEqual([
      'http://localhost:11434/v1/chat/completions',
    ]);
    expect(deriveChatCompletionsUrls('https://api.example.com/v1')).toEqual([
      'https://api.example.com/v1/chat/completions',
    ]);
    expect(deriveChatCompletionsUrls('https://api.example.com/openai')).toEqual([
      'https://api.example.com/openai/chat/completions',
    ]);
    expect(deriveChatCompletionsUrls('https://api.example.com/api')).toEqual([
      'https://api.example.com/api/chat/completions',
      'https://api.example.com/api/v1/chat/completions',
    ]);
    expect(deriveChatCompletionsUrls('https://api.example.com')).toEqual([
      'https://api.example.com/v1/chat/completions',
      'https://api.example.com/chat/completions',
    ]);
    expect(deriveChatCompletionsUrls('   ')).toEqual([]);
  });
});

describe('deriveEmbeddingsUrls', () => {
  it('derives robust embedding candidates from chat, responses, tags and Chat Completions URLs', () => {
    expect(deriveEmbeddingsUrls('https://api.example.com/v1/embeddings')).toEqual([
      'https://api.example.com/v1/embeddings',
    ]);
    expect(deriveEmbeddingsUrls('https://api.example.com/v1/chat/completions')).toEqual([
      'https://api.example.com/v1/embeddings',
    ]);
    expect(deriveEmbeddingsUrls('https://api.example.com/v1/responses')).toEqual([
      'https://api.example.com/v1/embeddings',
    ]);
    expect(deriveEmbeddingsUrls('http://localhost:11434/api/chat')).toEqual([
      'http://localhost:11434/v1/embeddings',
      'http://localhost:11434/embeddings',
      'http://localhost:11434/api/embeddings',
    ]);
    expect(deriveEmbeddingsUrls('http://localhost:11434/api/tags')).toEqual([
      'http://localhost:11434/v1/embeddings',
      'http://localhost:11434/api/embeddings',
      'http://localhost:11434/embeddings',
    ]);
    expect(deriveEmbeddingsUrls('https://api.example.com/v1/models')).toEqual([
      'https://api.example.com/v1/embeddings',
    ]);
    expect(deriveEmbeddingsUrls('https://api.example.com/openai/chat/completions')).toEqual([
      'https://api.example.com/openai/embeddings',
    ]);
    expect(deriveEmbeddingsUrls('https://api.example.com/api')).toEqual([
      'https://api.example.com/api/v1/embeddings',
      'https://api.example.com/api/embeddings',
    ]);
    expect(deriveEmbeddingsUrls('')).toEqual([]);
  });
});

describe('deriveAudioTranscriptionUrl', () => {
  it('derives transcription URLs from all supported endpoint shapes', () => {
    expect(deriveAudioTranscriptionUrl('https://api.example.com/v1/chat/completions')).toBe(
      'https://api.example.com/v1/audio/transcriptions'
    );
    expect(deriveAudioTranscriptionUrl('https://api.example.com/v1/responses')).toBe(
      'https://api.example.com/v1/audio/transcriptions'
    );
    expect(deriveAudioTranscriptionUrl('http://localhost:11434/api/chat')).toBe(
      'http://localhost:11434/v1/audio/transcriptions'
    );
    expect(deriveAudioTranscriptionUrl('http://localhost:11434/api/tags')).toBe(
      'http://localhost:11434/v1/audio/transcriptions'
    );
    expect(deriveAudioTranscriptionUrl('')).toBeNull();
  });
});

describe('API keys and failover classification', () => {
  it('dedupes keys and falls back to an empty key placeholder', () => {
    expect(
      getCandidateApiKeys({
        provider: 'custom',
        endpointUrl: 'https://example.com',
        model: 'm',
        apiKey: 'primary',
        apiKeys: ['primary', ' backup ', ''],
        temperature: 0.3,
        tone: 'concise',
        systemPrompt: '',
      })
    ).toEqual(['primary', 'backup']);
    expect(getCandidateApiKeys(null)).toEqual(['']);
  });

  it('treats auth/quota statuses and quota messages as failover errors', () => {
    for (const status of [401, 402, 403, 429]) {
      expect(isKeyFailoverError(status)).toBe(true);
    }
    expect(isKeyFailoverError(500, 'upstream overloaded')).toBe(false);
    expect(isKeyFailoverError(400, 'insufficient_quota')).toBe(true);
    expect(isKeyFailoverError(400, 'invalid_api_key')).toBe(true);
    expect(isKeyFailoverError(400, 'bad request')).toBe(false);
  });
});

describe('getEmbeddingModel', () => {
  const base = {
    provider: 'custom' as const,
    endpointUrl: 'https://example.com',
    model: 'm',
    apiKey: '',
    temperature: 0.3,
    tone: 'concise' as const,
    systemPrompt: '',
  };

  it('selects provider-aware defaults and honors FOLIO_EMBEDDING_MODEL', () => {
    const previous = process.env.FOLIO_EMBEDDING_MODEL;
    delete process.env.FOLIO_EMBEDDING_MODEL;
    try {
      expect(getEmbeddingModel(base)).toBe('text-embedding-3-small');
      expect(getEmbeddingModel({ ...base, provider: 'local' })).toBe('nomic-embed-text');
      expect(getEmbeddingModel(null)).toBe('text-embedding-3-small');
      process.env.FOLIO_EMBEDDING_MODEL = 'custom-embed';
      expect(getEmbeddingModel(base)).toBe('custom-embed');
    } finally {
      if (previous === undefined) delete process.env.FOLIO_EMBEDDING_MODEL;
      else process.env.FOLIO_EMBEDDING_MODEL = previous;
    }
  });
});

describe('chunkNoteText', () => {
  it('includes a title header and returns an empty list for empty notes', () => {
    expect(chunkNoteText('', '')).toEqual([]);
    expect(chunkNoteText('', '   ')).toEqual([]);
    expect(chunkNoteText('My Title', 'Body text')).toEqual(['# My Title\n\nBody text']);
  });

  it('keeps short notes as a single chunk', () => {
    const text = 'a'.repeat(500);
    expect(chunkNoteText('Title', text)).toHaveLength(1);
  });

  it('splits long notes into overlapping chunks and preserves content boundaries', () => {
    const paragraphs = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} ${'x'.repeat(80)}`);
    const content = paragraphs.join('\n\n');
    const chunks = chunkNoteText('Long Note', content);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].startsWith('# Long Note')).toBe(true);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(950);
      expect(chunk.trim().length).toBeGreaterThan(0);
    }
    // Consecutive chunks overlap by content carried over from the previous chunk.
    const combined = chunks.join('\n');
    expect(combined).toContain('Paragraph 29');
    const firstTail = chunks[0].slice(-60);
    expect(chunks[1]).toContain(firstTail.trim().slice(0, 20));
  });
});

describe('formatVectorLiteral', () => {
  it('serializes raw dimensions without padding or truncation', () => {
    expect(formatVectorLiteral([0.1, -2, 3.5])).toBe('[0.1,-2,3.5]');
    expect(formatVectorLiteral(Array.from({ length: 768 }, () => 1))).toMatch(/^\[1,(1,){766}1\]$/);
  });

  it('sanitizes non-finite values', () => {
    expect(formatVectorLiteral([1, Number.NaN, Number.POSITIVE_INFINITY])).toBe('[1,0,0]');
  });
});

