import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  findMatchingRecoveryHashIndex,
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpCodeForStep,
  generateTotpQrDataUrl,
  generateTotpSecret,
  getTotpStep,
  hashRecoveryCode,
  verifyTotpCode,
} from '@/lib/totp';

describe('TOTP two-factor authentication helpers', () => {
  const rfcSecret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));

  it('encodes and decodes Base32 secrets accurately', () => {
    expect(rfcSecret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(rfcSecret).toString('ascii')).toBe('12345678901234567890');
    expect(base32Decode('gezd gnbv-gy3t qojq gezd gnbv gy3t qojq=').toString('ascii')).toBe(
      '12345678901234567890'
    );
    expect(() => base32Decode('INVALID!@#')).toThrow();
  });

  it('matches RFC 6238 SHA-1 test vectors', () => {
    // RFC 6238 Appendix B (SHA1, 8-digit 94287082 -> 6-digit 287082 at t=59s, step=1)
    expect(getTotpStep(59_000)).toBe(1);
    expect(generateTotpCode(rfcSecret, 59_000)).toBe('287082');
    // t = 1111111109s -> 8-digit 07081804 -> 6-digit 081804
    expect(generateTotpCode(rfcSecret, 1_111_111_109_000)).toBe('081804');
  });

  it('verifies codes within +/-1 step window and blocks replay', () => {
    const secret = generateTotpSecret();
    expect(secret.length).toBe(32); // 160-bit secret -> 32 Base32 chars

    const nowMs = 1_750_000_000_000;
    const step = getTotpStep(nowMs);
    const currentCode = generateTotpCodeForStep(secret, step);
    const prevCode = generateTotpCodeForStep(secret, step - 1);
    const nextCode = generateTotpCodeForStep(secret, step + 1);
    const staleCode = generateTotpCodeForStep(secret, step - 2);

    const exact = verifyTotpCode(secret, currentCode, { timeMs: nowMs });
    expect(exact).toEqual({ valid: true, matchedStep: step });

    // Accepts whitespace/dashes around digits
    expect(verifyTotpCode(secret, `${currentCode.slice(0, 3)} ${currentCode.slice(3)}`, { timeMs: nowMs }).valid).toBe(
      true
    );

    // Accepts +/-1 step clock skew
    expect(verifyTotpCode(secret, prevCode, { timeMs: nowMs })).toEqual({ valid: true, matchedStep: step - 1 });
    expect(verifyTotpCode(secret, nextCode, { timeMs: nowMs })).toEqual({ valid: true, matchedStep: step + 1 });

    // Rejects outside window and malformed inputs
    expect(verifyTotpCode(secret, staleCode, { timeMs: nowMs }).valid).toBe(false);
    expect(verifyTotpCode(secret, '12345', { timeMs: nowMs }).valid).toBe(false);
    expect(verifyTotpCode(secret, 'abcdef', { timeMs: nowMs }).valid).toBe(false);

    // Anti-replay: once `step` is recorded as lastUsedStep, neither `step` nor `step - 1` can be reused
    expect(verifyTotpCode(secret, currentCode, { timeMs: nowMs, lastUsedStep: step }).valid).toBe(false);
    expect(verifyTotpCode(secret, prevCode, { timeMs: nowMs, lastUsedStep: step }).valid).toBe(false);
    // Next step is still accepted
    expect(verifyTotpCode(secret, nextCode, { timeMs: nowMs, lastUsedStep: step })).toEqual({
      valid: true,
      matchedStep: step + 1,
    });
  });

  it('builds a valid otpauth:// URI and generates a local PNG QR code data URL', async () => {
    const uri = buildOtpAuthUri('Alice+Work@Example.com', rfcSecret, 'Folio');
    expect(uri).toBe(
      `otpauth://totp/Folio:alice%2Bwork%40example.com?secret=${rfcSecret}&issuer=Folio&algorithm=SHA1&digits=6&period=30`
    );

    const qrDataUrl = await generateTotpQrDataUrl(uri);
    expect(qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(qrDataUrl.length).toBeGreaterThan(200);
  });

  it('generates unique recovery codes and matches SHA-256 hashes in constant time', () => {
    const codes = generateRecoveryCodes(8);
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const c of codes) {
      expect(c).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    }

    const hashes = codes.map(hashRecoveryCode);
    // Matches case-insensitively and without hyphen
    const idx = findMatchingRecoveryHashIndex(codes[3].toLowerCase().replace('-', ' '), hashes);
    expect(idx).toBe(3);

    // Does not match wrong or short code
    expect(findMatchingRecoveryHashIndex('AAAA-BBBB', hashes)).toBe(-1);
    expect(findMatchingRecoveryHashIndex('SHORT', hashes)).toBe(-1);
  });
});
