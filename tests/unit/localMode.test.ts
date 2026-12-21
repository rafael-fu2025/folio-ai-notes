import { afterEach, describe, expect, it } from 'vitest';
import { isLocalModeRequest, type HeaderReader } from '@/lib/auth';

function reader(headers: Record<string, string>): HeaderReader {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => map.get(name.toLowerCase()) ?? null };
}

const original = process.env.FOLIO_LOCAL_MODE;
afterEach(() => {
  if (original === undefined) delete process.env.FOLIO_LOCAL_MODE;
  else process.env.FOLIO_LOCAL_MODE = original;
});

describe('isLocalModeRequest', () => {
  it('is false when FOLIO_LOCAL_MODE is not enabled', () => {
    delete process.env.FOLIO_LOCAL_MODE;
    expect(isLocalModeRequest(reader({ host: 'localhost:3000' }))).toBe(false);
    process.env.FOLIO_LOCAL_MODE = 'false';
    expect(isLocalModeRequest(reader({ host: 'localhost:3000' }))).toBe(false);
  });

  it('accepts direct loopback requests when enabled', () => {
    process.env.FOLIO_LOCAL_MODE = 'true';
    expect(isLocalModeRequest(reader({ host: 'localhost:3000' }))).toBe(true);
    expect(isLocalModeRequest(reader({ host: '127.0.0.1:3000' }))).toBe(true);
    expect(isLocalModeRequest(reader({ host: '[::1]:3000' }))).toBe(true);
  });

  it('accepts Next.js loopback forwarding headers', () => {
    process.env.FOLIO_LOCAL_MODE = 'true';
    expect(
      isLocalModeRequest(
        reader({
          host: '127.0.0.1:3101',
          'x-forwarded-for': '::ffff:127.0.0.1',
          'x-forwarded-host': '127.0.0.1:3101',
        })
      )
    ).toBe(true);
  });

  it('rejects non-loopback hosts', () => {
    process.env.FOLIO_LOCAL_MODE = 'true';
    expect(isLocalModeRequest(reader({ host: 'evil.example' }))).toBe(false);
    expect(isLocalModeRequest(reader({ host: '192.168.1.20:3000' }))).toBe(false);
    expect(isLocalModeRequest(reader({}))).toBe(false);
  });

  it('rejects requests forwarded from non-loopback clients', () => {
    process.env.FOLIO_LOCAL_MODE = 'true';
    expect(
      isLocalModeRequest(reader({ host: 'localhost:3000', 'x-forwarded-for': '8.8.8.8' }))
    ).toBe(false);
    expect(
      isLocalModeRequest(
        reader({ host: 'localhost:3000', 'x-forwarded-for': '127.0.0.1, 8.8.8.8' })
      )
    ).toBe(false);
    expect(
      isLocalModeRequest(reader({ host: 'localhost:3000', 'x-forwarded-host': 'evil.example' }))
    ).toBe(false);
    expect(isLocalModeRequest(reader({ host: 'localhost:3000', 'x-real-ip': '8.8.8.8' }))).toBe(false);
    expect(
      isLocalModeRequest(reader({ host: 'localhost:3000', forwarded: 'for=8.8.8.8' }))
    ).toBe(false);
  });
});
