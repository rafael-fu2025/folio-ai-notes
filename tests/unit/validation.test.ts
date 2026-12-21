import { describe, expect, it } from 'vitest';
import {
  loginSchema,
  notePatchSchema,
  registerSchema,
  transcriptBodySchema,
  transformModeSchema,
} from '@/lib/validation';

describe('validation schemas', () => {
  it('normalizes email and enforces password length on register', () => {
    const parsed = registerSchema.parse({ email: '  User@Example.COM ', password: 'secret1' });
    expect(parsed.email).toBe('user@example.com');
    expect(() => registerSchema.parse({ email: 'a@b.com', password: '123' })).toThrow();
    expect(() => registerSchema.parse({ email: 'not-an-email', password: 'secret1' })).toThrow();
  });

  it('caps login lengths', () => {
    expect(loginSchema.safeParse({ email: 'a@b.com', password: 'x'.repeat(129) }).success).toBe(false);
    expect(loginSchema.safeParse({ email: 'a@b.com', password: 'x' }).success).toBe(true);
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
});
