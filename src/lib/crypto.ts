import crypto from 'crypto';

const PREFIX = 'enc:v1:';

function getKey(): Buffer {
  const secret =
    process.env.FOLIO_ENCRYPTION_KEY ||
    process.env.DATABASE_URL ||
    'folio-local-default-encryption-key-change-in-production';
  return crypto.createHash('sha256').update(secret).digest();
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
    if (!ivB64 || !tagB64 || !dataB64) return '';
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
  } catch {
    return '';
  }
}
