import { describe, expect, it } from 'vitest';
import {
  aiChatSchema,
  aiThreadCreateSchema,
  aiTranscriptCorrectSchema,
  loginSchema,
  notePatchSchema,
  registerSchema,
  resetPasswordSchema,
  transcriptBodySchema,
  transcriptCorrectionsApplySchema,
  transformModeSchema,
} from '@/lib/validation';

describe('validation schemas', () => {
  it('normalizes email and enforces password length on register', () => {
    const parsed = registerSchema.parse({ email: '  User@Example.COM ', password: 'secret1234' });
    expect(parsed.email).toBe('user@example.com');
    expect(() => registerSchema.parse({ email: 'a@b.com', password: '123' })).toThrow();
    expect(() => registerSchema.parse({ email: 'a@b.com', password: 'short6' })).toThrow();
    expect(() => registerSchema.parse({ email: 'not-an-email', password: 'secret1234' })).toThrow();
  });

  it('caps login lengths', () => {
    expect(loginSchema.safeParse({ email: 'a@b.com', password: 'x'.repeat(129) }).success).toBe(false);
    expect(loginSchema.safeParse({ email: 'a@b.com', password: 'x' }).success).toBe(true);
  });

  it('validates reset password payload with optional 2FA code', () => {
    const token = 'a'.repeat(32);
    expect(
      resetPasswordSchema.safeParse({ token, password: 'new-strong-password', totpCode: ' 123456 ' })
    ).toMatchObject({ success: true, data: { totpCode: '123456' } });
    expect(resetPasswordSchema.safeParse({ token, password: 'short9999' }).success).toBe(false);
    expect(
      resetPasswordSchema.safeParse({ token, password: 'new-strong-password', totpCode: 'x'.repeat(40) })
        .success
    ).toBe(false);
  });

  it('validates note patch fields', () => {
    expect(notePatchSchema.safeParse({ title: 'Hello', tags: ['a', 'b'], pinned: true }).success).toBe(true);
    expect(notePatchSchema.safeParse({ title: 'x'.repeat(501) }).success).toBe(false);
    expect(notePatchSchema.safeParse({ type: 'NotAType' }).success).toBe(false);
    expect(notePatchSchema.safeParse({ isPrivate: 'yes' }).success).toBe(false);
  });

  it('requires either segments or text in transcript bodies', () => {
    expect(transcriptBodySchema.safeParse({ text: 'hello' }).success).toBe(true);
    expect(transcriptBodySchema.safeParse({ segments: [{ text: 'hello' }] }).success).toBe(true);
    expect(transcriptBodySchema.safeParse({}).success).toBe(false);
    expect(transcriptBodySchema.safeParse({ segments: [{ text: 'x', startMs: -5 }] }).success).toBe(false);
  });

  it('rejects unknown transform modes', () => {
    expect(transformModeSchema.safeParse('translate').success).toBe(true);
    expect(transformModeSchema.safeParse('drop table').success).toBe(false);
  });

  it('validates transcript correction apply payloads', () => {
    const id = '00000000-0000-0000-0000-000000000002';
    expect(
      transcriptCorrectionsApplySchema.safeParse({
        corrections: [{ segmentId: id, original: 'coober net ease', corrected: 'Kubernetes' }],
      }).success
    ).toBe(true);
    // Empty batches are rejected.
    expect(transcriptCorrectionsApplySchema.safeParse({ corrections: [] }).success).toBe(false);
    // Segment ids must be UUIDs and text must be non-empty.
    expect(
      transcriptCorrectionsApplySchema.safeParse({
        corrections: [{ segmentId: 'abc', original: 'a', corrected: 'b' }],
      }).success
    ).toBe(false);
    expect(
      transcriptCorrectionsApplySchema.safeParse({
        corrections: [{ segmentId: id, original: 'a', corrected: '   ' }],
      }).success
    ).toBe(false);
    expect(
      transcriptCorrectionsApplySchema.safeParse({
        corrections: [{ segmentId: id, original: 'a', corrected: 'b', extra: true }],
      }).success
    ).toBe(true);
  });

  it('validates transcript correction suggestion requests', () => {
    const id = '00000000-0000-0000-0000-000000000002';
    expect(aiTranscriptCorrectSchema.safeParse({ noteId: id }).success).toBe(true);
    expect(aiTranscriptCorrectSchema.safeParse({ noteId: 'not-a-uuid' }).success).toBe(false);
    expect(aiTranscriptCorrectSchema.safeParse({}).success).toBe(false);
  });
});

describe('AI chat request schemas', () => {
  const id = '00000000-0000-0000-0000-000000000003';

  it('accepts a thread id and the notebook scope alongside the existing scopes', () => {
    expect(aiChatSchema.safeParse({ question: 'hi', threadId: id, scope: 'notebook' }).success).toBe(true);
    for (const scope of ['note', 'meetings', 'all']) {
      expect(aiChatSchema.safeParse({ question: 'hi', scope }).success).toBe(true);
    }
    // threadId is optional: older clients keep landing in the workspace chat.
    expect(aiChatSchema.safeParse({ question: 'hi' }).success).toBe(true);
  });

  it('rejects a malformed thread id and an unknown scope', () => {
    expect(aiChatSchema.safeParse({ question: 'hi', threadId: 'nope' }).success).toBe(false);
    expect(aiChatSchema.safeParse({ question: 'hi', scope: 'galaxy' }).success).toBe(false);
  });

  it('requires a notebook id for a notebook thread, and none for the fixed kinds', () => {
    expect(aiThreadCreateSchema.safeParse({ kind: 'notebook' }).success).toBe(false);
    expect(aiThreadCreateSchema.safeParse({ kind: 'notebook', notebookId: id }).success).toBe(true);
    expect(aiThreadCreateSchema.safeParse({ kind: 'workspace' }).success).toBe(true);
    expect(aiThreadCreateSchema.safeParse({ kind: 'unfiled' }).success).toBe(true);
    expect(aiThreadCreateSchema.safeParse({ kind: 'everything' }).success).toBe(false);
    expect(aiThreadCreateSchema.safeParse({ kind: 'workspace', notebookId: 'bad' }).success).toBe(false);
  });
});
