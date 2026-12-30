import crypto from 'node:crypto';
import QRCode from 'qrcode';

/**
 * Zero-dependency RFC 6238 TOTP (Time-based One-Time Password) and single-use
 * recovery code helpers for two-factor authentication.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[\s=-]+/g, '');
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) {
    throw new Error('Invalid Base32 secret.');
  }
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx < 0) throw new Error('Invalid Base32 character.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Generate a 160-bit (20-byte) Base32 TOTP secret. */
export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function getTotpStep(timeMs = Date.now()): number {
  return Math.floor(timeMs / 1000 / TOTP_PERIOD_SECONDS);
}

/** Compute the 6-digit RFC 6238 TOTP code for a given time step. */
export function generateTotpCodeForStep(secretBase32: string, step: number): string {
  const key = base32Decode(secretBase32);
  const counter = Buffer.alloc(8);
  const bigStep = BigInt(step);
  counter.writeBigUInt64BE(bigStep, 0);

  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const mod = 10 ** TOTP_DIGITS;
  return String(binary % mod).padStart(TOTP_DIGITS, '0');
}

export function generateTotpCode(secretBase32: string, timeMs = Date.now()): string {
  return generateTotpCodeForStep(secretBase32, getTotpStep(timeMs));
}

export interface VerifyTotpResult {
  valid: boolean;
  /** Matching counter step when valid; persist to block same-step replay. */
  matchedStep: number | null;
}

/**
 * Verify a 6-digit TOTP code within +/- `window` steps (default 1 = +/-30s).
 * Rejects any step <= `lastUsedStep` to prevent code replay.
 */
export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  opts: { timeMs?: number; window?: number; lastUsedStep?: number | null } = {}
): VerifyTotpResult {
  const code = String(rawCode || '').replace(/[\s-]+/g, '');
  if (!/^\d{6}$/.test(code)) return { valid: false, matchedStep: null };

  const currentStep = getTotpStep(opts.timeMs ?? Date.now());
  const window = opts.window ?? 1;
  const lastUsed =
    opts.lastUsedStep !== undefined && opts.lastUsedStep !== null
      ? Number(opts.lastUsedStep)
      : null;

  const providedBuf = Buffer.from(code, 'utf8');
  for (let delta = -window; delta <= window; delta++) {
    const step = currentStep + delta;
    if (step < 0) continue;
    if (lastUsed !== null && step <= lastUsed) continue;
    const expected = generateTotpCodeForStep(secretBase32, step);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return { valid: true, matchedStep: step };
    }
  }
  return { valid: false, matchedStep: null };
}

/** Build a standard otpauth:// URI compatible with Google Authenticator, 1Password, Authy, Bitwarden, etc. */
export function buildOtpAuthUri(email: string, secretBase32: string, issuer = 'Folio'): string {
  const cleanIssuer = encodeURIComponent(issuer);
  const label = `${cleanIssuer}:${encodeURIComponent(email.trim().toLowerCase())}`;
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secretBase32)}&issuer=${cleanIssuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

/**
 * Generate a local PNG data URL QR code for an otpauth:// URI.
 * Generated strictly server-side so the TOTP secret never leaves Folio to any
 * third-party QR image service.
 */
export async function generateTotpQrDataUrl(otpauthUri: string): Promise<string> {
  return QRCode.toDataURL(otpauthUri, {
    type: 'image/png',
    width: 220,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#111827',
      light: '#ffffff',
    },
  });
}

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomRecoveryCode(): string {
  const bytes = crypto.randomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function generateRecoveryCodes(count = 8): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    codes.add(randomRecoveryCode());
  }
  return Array.from(codes);
}

export function normalizeRecoveryCode(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function hashRecoveryCode(code: string): string {
  const normalized = normalizeRecoveryCode(code);
  return crypto.createHash('sha256').update(`folio-mfa-recovery:${normalized}`).digest('hex');
}

/**
 * Constant-time match of a recovery code against stored SHA-256 hashes.
 * Returns the index of the matching hash (or -1) so the caller can remove it.
 */
export function findMatchingRecoveryHashIndex(rawCode: string, storedHashes: string[]): number {
  const normalized = normalizeRecoveryCode(rawCode);
  if (normalized.length < 8 || !Array.isArray(storedHashes) || storedHashes.length === 0) {
    return -1;
  }
  const candidate = Buffer.from(hashRecoveryCode(normalized), 'hex');
  let matched = -1;
  for (let i = 0; i < storedHashes.length; i++) {
    const h = storedHashes[i];
    if (typeof h !== 'string' || h.length !== 64) continue;
    const expected = Buffer.from(h, 'hex');
    if (expected.length === candidate.length && crypto.timingSafeEqual(candidate, expected)) {
      matched = i;
    }
  }
  return matched;
}
