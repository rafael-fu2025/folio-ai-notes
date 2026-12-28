import { afterEach, describe, expect, it } from 'vitest';
import {
  EmailError,
  isPlausibleEmail,
  resetEmailTransport,
  sanitizeSubject,
  sendEmail,
  setEmailTransportFactoryForTests,
} from '@/lib/email/transport';
import type { EmailConfig } from '@/lib/email/config';

const CONFIG: EmailConfig = {
  host: 'smtp.gmail.com',
  port: 465,
  secure: true,
  user: 'folio@gmail.com',
  pass: 'apppassword1234',
  from: '"Folio" <folio@gmail.com>',
  appUrl: 'https://folio.example.com',
  logoUrl: '',
  logoDarkUrl: '',
};

afterEach(() => {
  setEmailTransportFactoryForTests(null);
  resetEmailTransport();
});

describe('email transport', () => {
  it('sends through the injected transport with sanitized subject and attachments', async () => {
    const sent: Array<Record<string, unknown>> = [];
    setEmailTransportFactoryForTests(() => ({
      sendMail: async (msg: Record<string, unknown>) => {
        sent.push(msg);
        return { messageId: '<mock@folio>', accepted: ['to@example.com'] };
      },
      verify: async () => true,
      close: () => undefined,
    }) as never);

    const res = await sendEmail(
      {
        to: 'to@example.com',
        subject: 'Hello\r\nBcc: evil@example.com',
        html: '<p>Hi</p>',
        text: 'Hi',
        attachments: [{ filename: 'a.txt', content: 'x', contentType: 'text/plain' }],
      },
      CONFIG
    );

    expect(res.ok).toBe(true);
    expect(res.messageId).toBe('<mock@folio>');
    expect(sent).toHaveLength(1);
    expect(sent[0].from).toBe(CONFIG.from);
    expect(sent[0].to).toBe('to@example.com');
    expect(sent[0].subject).toBe('Hello Bcc: evil@example.com');
    expect((sent[0].attachments as Array<{ filename: string }>)[0].filename).toBe('a.txt');
  });

  it('refuses to send when email is not configured', async () => {
    await expect(
      sendEmail({ to: 'to@example.com', subject: 'x', html: 'x', text: 'x' }, { ...CONFIG, pass: '' })
    ).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
  });

  it('rejects invalid recipients', async () => {
    await expect(
      sendEmail({ to: 'not-an-email', subject: 'x', html: 'x', text: 'x' }, CONFIG)
    ).rejects.toMatchObject({ code: 'INVALID_RECIPIENT' });
    await expect(
      sendEmail({ to: 'a@b.com\r\nBcc: x@y.com', subject: 'x', html: 'x', text: 'x' }, CONFIG)
    ).rejects.toMatchObject({ code: 'INVALID_RECIPIENT' });
  });

  it('maps SMTP auth failures to an admin-safe EmailError message', async () => {
    setEmailTransportFactoryForTests(() => ({
      sendMail: async () => {
        const err = Object.assign(new Error('Invalid login: 535 5.7.8'), { code: 'EAUTH', responseCode: 535 });
        throw err;
      },
      verify: async () => true,
      close: () => undefined,
    }) as never);

    let caught: unknown;
    try {
      await sendEmail({ to: 'to@example.com', subject: 'x', html: 'x', text: 'x' }, CONFIG);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(EmailError);
    expect((caught as EmailError).safeMessage).toContain('App Password');
    expect((caught as EmailError).safeMessage).not.toContain('apppassword1234');
  });

  it('sanitizes subjects and validates addresses', () => {
    expect(sanitizeSubject('a\r\nb')).toBe('a b');
    expect(sanitizeSubject('x'.repeat(300)).length).toBeLessThanOrEqual(200);
    expect(isPlausibleEmail('user@example.com')).toBe(true);
    expect(isPlausibleEmail('user@')).toBe(false);
    expect(isPlausibleEmail('user@example.com\n')).toBe(false);
  });
});
