import crypto from 'crypto';

const PREFIX = 'enc:v1:';

let warnedAboutDevKey = false;

function deriveKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

function getKey(): Buffer {
  const explicit = (process.env.FOLIO_ENCRYPTION_KEY || '').trim();
  if (explicit) {
    return deriveKey(explicit);
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'FOLIO_ENCRYPTION_KEY is required in production to encrypt stored AI provider keys.'
    );
  }

  const devSecret = (process.env.DATABASE_URL || '').trim();
  if (!devSecret) {
    throw new Error(
      'FOLIO_ENCRYPTION_KEY is required (in development, DATABASE_URL can be used as a fallback).'
    );
  }
  if (!warnedAboutDevKey) {
    warnedAboutDevKey = true;
    console.warn(
      '[crypto] FOLIO_ENCRYPTION_KEY is not set; deriving a development key from DATABASE_URL. Set FOLIO_ENCRYPTION_KEY before deploying.'
    );
  }
  return deriveKey(devSecret);
}

export function encryptSecret(plaintext: string): string {
  const trimmed = (plaintext || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith(PREFIX)) return trimmed;

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(stored: string | null | undefined): string {
  if (!stored) return '';
  if (!stored.startsWith(PREFIX)) {
    // Legacy plaintext value saved before encryption was added
    return stored;
  }
  try {
    const rest = stored.slice(PREFIX.length);
    const [ivB64, tagB64, dataB64] = rest.split(':');
    if (!ivB64 || !tagB64 || !dataB64) {
      console.warn('[crypto] Failed to decrypt stored secret: malformed ciphertext.');
      return '';
    }
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getKey(),
      Buffer.from(ivB64, 'base64')
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch (err) {
    console.warn(
      '[crypto] Failed to decrypt stored secret. The encryption key may have changed.',
      err instanceof Error ? err.message : undefined
    );
    return '';
  }
}
