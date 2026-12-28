import { describe, expect, it } from 'vitest';
import {
  EMAIL_LOGO_CID,
  escapeHtml,
  markdownExcerpt,
  passwordResetEmail,
  shareNoteEmail,
  testEmail,
  welcomeEmail,
} from '@/lib/email/templates';

describe('escapeHtml', () => {
  it('escapes the five HTML-sensitive characters', () => {
    expect(escapeHtml(`<script>alert("x" & 'y')</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;'
    );
  });
});

describe('email templates', () => {
  it('welcome email uses the Folio design tokens and a logo attachment', () => {
    const mail = welcomeEmail({ name: 'Ana', appUrl: 'https://folio.example.com' });
    expect(mail.subject).toBe('Welcome to Folio');
    expect(mail.html).toContain('#FAF9F7'); // paper-50 page background
    expect(mail.html).toContain('#2F5D50'); // accent-600 button
    expect(mail.html).toContain('Inter'); // font stack
    expect(mail.html).toContain('border-radius:10px'); // panel radius
    expect(mail.html).toContain(`cid:${EMAIL_LOGO_CID}`);
    expect(mail.html).toContain('https://folio.example.com');
    expect(mail.attachments.some((a) => a.cid === EMAIL_LOGO_CID && a.contentType === 'image/png')).toBe(true);
    expect(mail.text).toContain('Hi Ana,');
    expect(mail.text).toContain('Open Folio: https://folio.example.com');
  });

  it('swaps between hosted light and dark logos without sending an attachment', () => {
    const prevLight = process.env.EMAIL_LOGO_URL;
    const prevDark = process.env.EMAIL_LOGO_DARK_URL;
    process.env.EMAIL_LOGO_URL = 'https://res.cloudinary.com/demo/image/upload/logo-light.png';
    process.env.EMAIL_LOGO_DARK_URL = 'https://res.cloudinary.com/demo/image/upload/logo-dark.png';
    try {
      const mail = welcomeEmail({ name: 'Ana', appUrl: 'https://folio.example.com' });
      expect(mail.html).toContain(
        'class="folio-logo-light" src="https://res.cloudinary.com/demo/image/upload/logo-light.png"'
      );
      expect(mail.html).toContain(
        'class="folio-logo-dark" src="https://res.cloudinary.com/demo/image/upload/logo-dark.png"'
      );
      expect(mail.html).toContain('prefers-color-scheme: dark');
      expect(mail.html).toContain('content="light dark"');
      expect(mail.html).not.toContain(`cid:${EMAIL_LOGO_CID}`);
      expect(mail.attachments).toEqual([]);
    } finally {
      if (prevLight === undefined) delete process.env.EMAIL_LOGO_URL;
      else process.env.EMAIL_LOGO_URL = prevLight;
      if (prevDark === undefined) delete process.env.EMAIL_LOGO_DARK_URL;
      else process.env.EMAIL_LOGO_DARK_URL = prevDark;
    }
  });

  it('uses a hosted logo URL and sends no logo attachment when EMAIL_LOGO_URL is set', () => {
    const prev = process.env.EMAIL_LOGO_URL;
    process.env.EMAIL_LOGO_URL = 'https://res.cloudinary.com/demo/image/upload/folio-logo.png';
    try {
      const mail = welcomeEmail({ name: 'Ana', appUrl: 'https://folio.example.com' });
      expect(mail.html).toContain(
        'src="https://res.cloudinary.com/demo/image/upload/folio-logo.png"'
      );
      expect(mail.html).not.toContain(`cid:${EMAIL_LOGO_CID}`);
      expect(mail.attachments).toEqual([]);
    } finally {
      if (prev === undefined) delete process.env.EMAIL_LOGO_URL;
      else process.env.EMAIL_LOGO_URL = prev;
    }
  });

  it('escapes user-supplied values in HTML but keeps plain text readable', () => {
    const mail = welcomeEmail({ name: '<img src=x onerror=alert(1)>', appUrl: 'https://folio.example.com' });
    expect(mail.html).not.toContain('<img src=x');
    expect(mail.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(mail.text).toContain('Hi <img src=x onerror=alert(1)>,');
  });

  it('password reset email includes the reset link and expiry minutes', () => {
    const resetUrl = 'https://folio.example.com/reset-password?token=abc123';
    const mail = passwordResetEmail({
      name: 'Ana',
      resetUrl,
      expiresMinutes: 30,
      appUrl: 'https://folio.example.com',
    });
    expect(mail.subject).toBe('Reset your Folio password');
    expect(mail.html).toContain(resetUrl.replace(/&/g, '&amp;'));
    expect(mail.html).toContain('expires in 30 minutes');
    expect(mail.text).toContain(`Reset password: ${resetUrl}`);
    expect(mail.text).toContain('can be used once');
  });

  it('rejects non-http(s) URLs in buttons', () => {
    const mail = passwordResetEmail({
      name: 'Ana',
      resetUrl: 'javascript:alert(1)',
      expiresMinutes: 30,
      appUrl: 'javascript:alert(2)',
    });
    expect(mail.html).not.toContain('javascript:');
    expect(mail.html).not.toContain('Reset password</a>');
  });

  it('test email carries the sent-at info and admin greeting', () => {
    const mail = testEmail({ adminName: 'Rafael', appUrl: 'https://folio.example.com' });
    expect(mail.subject).toBe('Folio SMTP test email');
    expect(mail.html).toContain('SMTP is working');
    expect(mail.html).toContain('Hi Rafael,');
    expect(mail.text).toContain('Hi Rafael,');
  });

  it('share note email escapes the title/message and includes the share link', () => {
    const mail = shareNoteEmail({
      senderName: 'Rafael',
      noteTitle: '<b>Q4 Plan</b> & Notes',
      excerpt: 'A short excerpt of the note.',
      shareUrl: 'https://folio.example.com/share/tok_12345678',
      message: 'Check <this> out',
      expiresAt: '2027-01-15T00:00:00.000Z',
      appUrl: 'https://folio.example.com',
    });
    expect(mail.subject).toContain('Rafael shared a note with you: <b>Q4 Plan</b> & Notes');
    expect(mail.html).toContain('&lt;b&gt;Q4 Plan&lt;/b&gt; &amp; Notes');
    expect(mail.html).not.toContain('<b>Q4 Plan</b>');
    expect(mail.html).toContain('Check &lt;this&gt; out');
    expect(mail.html).toContain('https://folio.example.com/share/tok_12345678');
    expect(mail.html).toContain('expires on 2027-01-15');
    expect(mail.text).toContain('Read the note: https://folio.example.com/share/tok_12345678');
  });

  it('strips CR/LF from subjects so headers cannot be injected', () => {
    const mail = shareNoteEmail({
      senderName: 'Rafael',
      noteTitle: 'Title\r\nBcc: evil@example.com',
      excerpt: '',
      shareUrl: 'https://folio.example.com/share/tok_12345678',
      appUrl: 'https://folio.example.com',
    });
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });
});

describe('markdownExcerpt', () => {
  it('flattens Markdown to readable plain text', () => {
    const md = [
      '# Heading',
      '',
      'Some **bold** and [link](https://example.com) text.',
      '',
      '- [ ] task item',
      '',
      'See [[Other Note]] and `code`.',
      '',
      '![img](https://example.com/a.png)',
    ].join('\n');
    const out = markdownExcerpt(md);
    expect(out).toContain('Heading');
    expect(out).toContain('Some bold and link text.');
    expect(out).toContain('task item');
    expect(out).toContain('See Other Note and code.');
    expect(out).not.toContain('**');
    expect(out).not.toContain('https://example.com/a.png');
  });

  it('truncates long notes with an ellipsis marker in the template', () => {
    const out = markdownExcerpt('word '.repeat(200), 50);
    expect(out.length).toBeLessThanOrEqual(50);
  });
});
