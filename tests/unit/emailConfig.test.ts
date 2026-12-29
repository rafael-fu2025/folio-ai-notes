import { describe, expect, it } from 'vitest';
import {
  describeSmtpError,
  getAppOrigin,
  getEmailConfig,
  isEmailConfigured,
  maskEmailConfig,
  normalizeAppPassword,
  normalizeAppUrl,
  normalizeEmailLogoUrl,
} from '@/lib/email/config';

describe('getEmailConfig', () => {
  it('defaults to Gmail SMTP on port 465 with implicit TLS', () => {
    const cfg = getEmailConfig({});
    expect(cfg.host).toBe('smtp.gmail.com');
    expect(cfg.port).toBe(465);
    expect(cfg.secure).toBe(true);
    expect(cfg.appUrl).toBe('');
    expect(isEmailConfigured(cfg)).toBe(false);
  });

  it('derives secure=false for port 587 unless explicitly set', () => {
    const cfg = getEmailConfig({ SMTP_PORT: '587', SMTP_USER: 'a@gmail.com', SMTP_PASS: 'x' });
    expect(cfg.port).toBe(587);
    expect(cfg.secure).toBe(false);
    const forced = getEmailConfig({ SMTP_PORT: '587', SMTP_SECURE: 'true' });
    expect(forced.secure).toBe(true);
  });

  it('strips spaces from Google App Passwords and defaults From to the SMTP user', () => {
    const cfg = getEmailConfig({
      SMTP_USER: 'folio.notes@gmail.com',
      SMTP_PASS: 'abcd efgh ijkl mnop',
    });
    expect(cfg.pass).toBe('abcdefghijklmnop');
    expect(cfg.from).toBe('"Folio" <folio.notes@gmail.com>');
    expect(isEmailConfigured(cfg)).toBe(true);
  });

  it('keeps an explicit SMTP_FROM and normalizes FOLIO_APP_URL', () => {
    const cfg = getEmailConfig({
      SMTP_USER: 'a@gmail.com',
      SMTP_PASS: 'secret',
      SMTP_FROM: 'Folio Notes <notes@example.com>',
      FOLIO_APP_URL: 'https://notes.example.com/',
    });
    expect(cfg.from).toBe('Folio Notes <notes@example.com>');
    expect(cfg.appUrl).toBe('https://notes.example.com');
  });

  it('ignores non-http app URLs', () => {
    expect(normalizeAppUrl('javascript:alert(1)')).toBe('');
    expect(normalizeAppUrl('ftp://example.com')).toBe('');
    expect(normalizeAppUrl('not a url')).toBe('');
  });

  it('normalizes App Password whitespace', () => {
    expect(normalizeAppPassword('  abcd efgh\nijkl  mnop ')).toBe('abcdefghijklmnop');
  });

  it('reads and validates the optional hosted email logo URLs', () => {
    expect(getEmailConfig({}).logoUrl).toBe('');
    expect(getEmailConfig({}).logoDarkUrl).toBe('');
    const cfg = getEmailConfig({
      EMAIL_LOGO_URL: 'https://res.cloudinary.com/demo/image/upload/folio-logo.png',
      EMAIL_LOGO_DARK_URL: 'https://res.cloudinary.com/demo/image/upload/folio-logo-dark.png',
    });
    expect(cfg.logoUrl).toBe('https://res.cloudinary.com/demo/image/upload/folio-logo.png');
    expect(cfg.logoDarkUrl).toBe(
      'https://res.cloudinary.com/demo/image/upload/folio-logo-dark.png'
    );
    expect(normalizeEmailLogoUrl('javascript:alert(1)')).toBe('');
    expect(normalizeEmailLogoUrl('not a url')).toBe('');
  });
});

describe('maskEmailConfig', () => {
  it('never includes the password and reports missing variables', () => {
    const masked = maskEmailConfig(
      getEmailConfig({ SMTP_USER: 'a@gmail.com', SMTP_PASS: 'supersecret' })
    );
    expect(masked.configured).toBe(true);
    expect(masked.hasPassword).toBe(true);
    expect(masked.user).toBe('a@gmail.com');
    expect(masked.logoUrl).toBe('');
    expect(masked.logoDarkUrl).toBe('');
    expect(masked.missing).toEqual([]);
    expect(JSON.stringify(masked)).not.toContain('supersecret');

    const missing = maskEmailConfig(getEmailConfig({}));
    expect(missing.configured).toBe(false);
    expect(missing.missing).toEqual(['SMTP_USER', 'SMTP_PASS']);
  });
});

describe('getAppOrigin', () => {
  it('prefers FOLIO_APP_URL', () => {
    expect(
      getAppOrigin(new Request('http://localhost:3000/api/auth/forgot-password'), {
        FOLIO_APP_URL: 'https://notes.example.com/',
      })
    ).toBe('https://notes.example.com');
  });

  it('ignores spoofed request host and forwarded headers (F-04)', () => {
    const req = new Request('http://127.0.0.1:3101/api/auth/forgot-password', {
      headers: {
        host: 'attacker.example.com',
        'x-forwarded-host': 'evil.example.com',
        'x-forwarded-proto': 'https',
      },
    });
    expect(getAppOrigin(req, {})).toBe('http://127.0.0.1:3101');
  });

  it('uses the request origin when no env or host header is set', () => {
    const req = new Request('http://localhost:3000/api/auth/forgot-password');
    expect(getAppOrigin(req, {})).toBe('http://localhost:3000');
  });
});

describe('describeSmtpError', () => {
  it('explains Gmail credential rejections', () => {
    expect(describeSmtpError({ code: 'EAUTH', responseCode: 535, message: 'Invalid login' })).toContain(
      'App Password'
    );
    expect(describeSmtpError({ message: 'Username and Password not accepted' })).toContain('2-Step Verification');
  });

  it('explains host, connection, and recipient errors', () => {
    expect(describeSmtpError({ code: 'ENOTFOUND' })).toContain('SMTP_HOST');
    expect(describeSmtpError({ code: 'ETIMEDOUT' })).toContain('SMTP_PORT');
    expect(describeSmtpError({ code: 'EENVELOPE' })).toContain('recipient');
    expect(describeSmtpError({ message: 'self signed certificate' })).toContain('TLS');
  });

  it('falls back to a generic message without leaking internals', () => {
    const msg = describeSmtpError(new Error('ECONNRESET secret-stack-detail'));
    expect(msg).toBe('Could not send the email. Check the SMTP settings in .env.local and try again.');
  });
});
