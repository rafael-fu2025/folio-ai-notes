import fs from 'node:fs';
import path from 'node:path';
import type { EmailAttachment } from './transport';
import { normalizeEmailLogoUrl } from './config';

/**
 * Folio email templates.
 *
 * Table-based HTML with inline styles only (Gmail/Outlook safe), matching the
 * app's design tokens:
 *   paper 50 #FAF9F7 · 100 #F4F2EE · 200 #E8E5DF · 300 #D6D1C7
 *   ink   950 #111110 · 600 #4F4E49 · 500 #6F6D66 · 400 #9A978E
 *   accent 600 #2F5D50 · 700 #244A3F · 50 #EEF4F1
 *   radii 6px controls, 10px panels · Inter / system sans
 * Every dynamic value is HTML-escaped; subjects strip newlines.
 */

export const EMAIL_LOGO_CID = 'folio-logo@folio';

const COLORS = {
  page: '#FAF9F7',
  surface: '#FFFFFF',
  paper100: '#F4F2EE',
  paper200: '#E8E5DF',
  paper300: '#D6D1C7',
  ink950: '#111110',
  ink700: '#31312E',
  ink600: '#4F4E49',
  ink500: '#6F6D66',
  ink400: '#9A978E',
  accent600: '#2F5D50',
  accent700: '#244A3F',
  accent50: '#EEF4F1',
} as const;

const FONT_STACK =
  "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeSubject(subject: string): string {
  const clean = String(subject || '').replace(/[\r\n]+/g, ' ').trim();
  return clean.length > 180 ? `${clean.slice(0, 177)}…` : clean;
}

function sanitizeUrl(url: string): string {
  const raw = String(url || '').trim();
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.toString();
  } catch {
    // invalid URL
  }
  return '';
}

/** Read the Folio logo once for CID embedding. Returns null when unavailable. */
function loadLogoAttachment(): EmailAttachment | null {
  try {
    const logoPath = path.join(process.cwd(), 'public', 'logo-light.png');
    const data = fs.readFileSync(logoPath);
    if (!data.length) return null;
    return {
      filename: 'folio-logo.png',
      content: data,
      contentType: 'image/png',
      cid: EMAIL_LOGO_CID,
    };
  } catch {
    return null;
  }
}

function logoAttachments(): EmailAttachment[] {
  // A hosted logo URL (e.g. Cloudinary) is loaded remotely by the email client,
  // so the logo is not sent or shown as an attachment.
  if (normalizeEmailLogoUrl(process.env.EMAIL_LOGO_URL)) return [];
  const logo = loadLogoAttachment();
  return logo ? [logo] : [];
}
interface LayoutInput {
  /** Hidden inbox preview text. */
  preheader: string;
  /** Heading at the top of the card. */
  heading: string;
  /** Inner HTML for the body. */
  bodyHtml: string;
  /** Optional primary action button. */
  action?: { label: string; url: string };
  /** Optional small note under the button (e.g. link fallback). */
  actionNote?: string;
  /** Footer reason line, e.g. "You received this email because…". */
  footerReason: string;
  appUrl: string;
}

function renderLayout(input: LayoutInput): string {
  const safeAppUrl = sanitizeUrl(input.appUrl);
  const safeActionUrl = input.action ? sanitizeUrl(input.action.url) : '';
  const hostedLogoUrl = normalizeEmailLogoUrl(process.env.EMAIL_LOGO_URL);
  const hostedDarkLogoUrl = normalizeEmailLogoUrl(process.env.EMAIL_LOGO_DARK_URL);
  const lightLogoSrc = hostedLogoUrl || (safeAppUrl ? `cid:${EMAIL_LOGO_CID}` : '');
  const darkLogoSrc = hostedDarkLogoUrl;
  const supportsDark = Boolean(darkLogoSrc);
  const colorScheme = supportsDark ? 'light dark' : 'light';
  const darkModeStyle = supportsDark
    ? `
  <style>
    @media (prefers-color-scheme: dark) {
      body.folio-body, table.folio-page { background-color:#111110 !important; }
      td.folio-card { background-color:#1C1C1A !important; border-color:#33322E !important; }
      td.folio-heading { color:#FAF9F7 !important; }
      td.folio-brand { color:#FAF9F7 !important; }
      td.folio-content { color:#D6D1C7 !important; }
      td.folio-content .folio-strong { color:#FAF9F7 !important; }
      td.folio-content .folio-muted { color:#9A978E !important; }
      td.folio-info-box { background-color:#262522 !important; border-color:#33322E !important; color:#D6D1C7 !important; }
      .folio-info-label { color:#9A978E !important; }
      .folio-info-value { color:#FAF9F7 !important; }
      td.folio-quote { border-left-color:#4A4842 !important; color:#D6D1C7 !important; }
      td.folio-footer { color:#9A978E !important; }
      td.folio-footer a { color:#B5B1A7 !important; }
      .folio-logo-light { display:none !important; mso-hide:all; }
      .folio-logo-dark { display:block !important; }
    }
  </style>`
    : '';
  const logoImgStyle =
    'display:block;width:28px;height:28px;border:0;outline:none;text-decoration:none;';
  const logoHtml = lightLogoSrc
    ? darkLogoSrc
      ? `<img class="folio-logo-light" src="${escapeHtml(lightLogoSrc)}" width="28" height="28" alt="Folio" style="${logoImgStyle}" /><img class="folio-logo-dark" src="${escapeHtml(darkLogoSrc)}" width="28" height="28" alt="Folio" style="display:none;mso-hide:all;width:28px;height:28px;border:0;outline:none;text-decoration:none;" />`
      : `<img class="folio-logo-light" src="${escapeHtml(lightLogoSrc)}" width="28" height="28" alt="Folio" style="${logoImgStyle}" />`
    : `<span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:6px;background-color:${COLORS.accent600};color:#FAF9F7;font-family:${FONT_STACK};font-size:14px;font-weight:700;">F</span>`;

  const actionHtml =
    input.action && safeActionUrl
      ? `
              <tr>
                <td style="padding:8px 0 4px 0;">
                  <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                    <tr>
                      <td align="center" bgcolor="${COLORS.accent600}" style="border-radius:6px;background-color:${COLORS.accent600};">
                        <a href="${escapeHtml(safeActionUrl)}" target="_blank" rel="noopener noreferrer"
                           style="display:inline-block;padding:12px 24px;font-family:${FONT_STACK};font-size:14px;font-weight:600;line-height:20px;color:#FAF9F7;text-decoration:none;border-radius:6px;border-top:1px solid #3A7363;border-bottom:1px solid ${COLORS.accent700};">
                          ${escapeHtml(input.action.label)}
                        </a>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
              ${
                input.actionNote
                  ? `<tr>
                <td class="folio-muted" style="padding:8px 0 0 0;font-family:${FONT_STACK};font-size:12px;line-height:18px;color:${COLORS.ink500};">
                  ${escapeHtml(input.actionNote)}
                </td>
              </tr>`
                  : ''
              }`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="${colorScheme}" />
  <meta name="supported-color-schemes" content="${colorScheme}" />
  <title>${escapeHtml(input.heading)}</title>${darkModeStyle}
</head>
<body class="folio-body" style="margin:0;padding:0;background-color:${COLORS.page};color:${COLORS.ink600};-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${COLORS.page};">
    ${escapeHtml(input.preheader)}
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="folio-page" style="background-color:${COLORS.page};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;">
          <tr>
            <td style="padding:0 0 16px 0;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    ${logoHtml}
                  </td>
                  <td class="folio-brand" style="vertical-align:middle;font-family:${FONT_STACK};font-size:15px;font-weight:600;letter-spacing:-0.01em;color:${COLORS.ink950};">
                    Folio
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="folio-card" style="background-color:${COLORS.surface};border:1px solid ${COLORS.paper200};border-radius:10px;padding:0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td class="folio-heading" style="padding:28px 32px 4px 32px;font-family:${FONT_STACK};font-size:20px;line-height:28px;font-weight:600;letter-spacing:-0.01em;color:${COLORS.ink950};">
                    ${escapeHtml(input.heading)}
                  </td>
                </tr>
                <tr>
                  <td class="folio-content" style="padding:12px 32px 32px 32px;font-family:${FONT_STACK};font-size:14px;line-height:22px;color:${COLORS.ink600};">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      ${input.bodyHtml}
                      ${actionHtml}
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="folio-footer" style="padding:16px 8px 0 8px;font-family:${FONT_STACK};font-size:11px;line-height:17px;color:${COLORS.ink400};">
              ${escapeHtml(input.footerReason)}
              ${
                safeAppUrl
                  ? `<br /><a href="${escapeHtml(safeAppUrl)}" target="_blank" rel="noopener noreferrer" style="color:${COLORS.ink500};text-decoration:underline;">Open Folio</a>`
                  : ''
              }
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function paragraph(html: string, padding = '0 0 14px 0'): string {
  return `<tr><td style="padding:${padding};">${html}</td></tr>`;
}

function infoBox(rows: Array<[string, string]>): string {
  const lines = rows
    .map(
      ([label, value]) =>
        `<div style="margin:0 0 4px 0;"><span class="folio-info-label" style="color:${COLORS.ink500};">${escapeHtml(label)}</span> <span class="folio-info-value" style="color:${COLORS.ink950};font-weight:500;">${escapeHtml(value)}</span></div>`
    )
    .join('');
  // Emitted as a <tr> so it is a valid child of the body content table.
  return `<tr><td style="padding:4px 0 16px 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr><td class="folio-info-box" style="background-color:${COLORS.paper100};border:1px solid ${COLORS.paper200};border-radius:6px;padding:12px 14px;font-family:${FONT_STACK};font-size:13px;line-height:20px;color:${COLORS.ink600};">
        ${lines}
      </td></tr>
    </table>
  </td></tr>`;
}

function quoteBox(text: string): string {
  // Emitted as a <tr> so it is a valid child of the body content table.
  return `<tr><td style="padding:4px 0 16px 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr><td class="folio-quote" style="border-left:2px solid ${COLORS.paper300};padding:4px 0 4px 14px;font-family:${FONT_STACK};font-size:14px;line-height:22px;color:${COLORS.ink600};font-style:italic;white-space:pre-wrap;">
        ${escapeHtml(text)}
      </td></tr>
    </table>
  </td></tr>`;
}

function greeting(name: string): string {
  const clean = String(name || '').trim();
  return clean ? `Hi ${escapeHtml(clean)},` : 'Hi there,';
}

function plainGreeting(name: string): string {
  const clean = String(name || '').trim();
  return clean ? `Hi ${clean},` : 'Hi there,';
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
  attachments: EmailAttachment[];
}

export interface WelcomeEmailInput {
  name: string;
  appUrl: string;
}

export function welcomeEmail({ name, appUrl }: WelcomeEmailInput): RenderedEmail {
  const safeUrl = sanitizeUrl(appUrl);
  const subject = sanitizeSubject('Welcome to Folio');
  const heading = 'Welcome to Folio';
  const bodyHtml = [
    paragraph(greeting(name)),
    paragraph(
      'Your workspace is ready. Capture notes, clip the web, record live transcripts, and ask the AI assistant anything about what you have saved.'
    ),
    infoBox([
      ['Notebooks', 'Organize notes into folders'],
      ['AI Assistant', 'Search, summarize, and draft across your notes'],
      ['Share links', 'Publish a formatted read-only page for any note'],
    ]),
    paragraph(
      'If you did not create this account, you can safely ignore this email.',
      '4px 0 0 0'
    ),
  ].join('');

  const html = renderLayout({
    preheader: 'Your Folio workspace is ready.',
    heading,
    bodyHtml,
    action: safeUrl ? { label: 'Open Folio', url: safeUrl } : undefined,
    footerReason: 'You received this email because an account was created with this address on Folio.',
    appUrl: safeUrl,
  });

  const text = [
    plainGreeting(name),
    '',
    'Your workspace is ready. Capture notes, clip the web, record live transcripts, and ask the AI assistant anything about what you have saved.',
    '',
    safeUrl ? `Open Folio: ${safeUrl}` : '',
    '',
    'If you did not create this account, you can safely ignore this email.',
  ]
    .filter((line, i, arr) => !(line === '' && arr[i - 1] === ''))
    .join('\n');

  return { subject, html, text, attachments: logoAttachments() };
}

export interface PasswordResetEmailInput {
  name: string;
  resetUrl: string;
  expiresMinutes: number;
  appUrl: string;
}

export function passwordResetEmail({
  name,
  resetUrl,
  expiresMinutes,
  appUrl,
}: PasswordResetEmailInput): RenderedEmail {
  const safeResetUrl = sanitizeUrl(resetUrl);
  const safeAppUrl = sanitizeUrl(appUrl);
  const subject = sanitizeSubject('Reset your Folio password');
  const heading = 'Reset your password';
  const minutes = Math.max(1, Math.round(Number(expiresMinutes) || 30));

  const bodyHtml = [
    paragraph(greeting(name)),
    paragraph('We received a request to reset the password for your Folio account. Click the button below to choose a new password.'),
    paragraph(
      `This link expires in ${minutes} minute${minutes === 1 ? '' : 's'} and can be used once.`,
      '0 0 14px 0'
    ),
    paragraph(
      'If you did not request a password reset, you can ignore this email — your password will stay the same.',
      '4px 0 0 0'
    ),
  ].join('');

  const html = renderLayout({
    preheader: 'Choose a new password for your Folio account.',
    heading,
    bodyHtml,
    action: safeResetUrl ? { label: 'Reset password', url: safeResetUrl } : undefined,
    actionNote: safeResetUrl
      ? `If the button does not work, copy and paste this link into your browser: ${safeResetUrl}`
      : undefined,
    footerReason: 'You received this email because a password reset was requested for your Folio account.',
    appUrl: safeAppUrl,
  });

  const text = [
    'Hi' + (name && name.trim() ? ` ${name.trim()}` : ' there') + ',',
    '',
    'We received a request to reset the password for your Folio account. Open the link below to choose a new password.',
    '',
    safeResetUrl ? `Reset password: ${safeResetUrl}` : 'Reset link unavailable — request a new one from the sign-in screen.',
    '',
    `This link expires in ${minutes} minute${minutes === 1 ? '' : 's'} and can be used once.`,
    '',
    'If you did not request a password reset, you can ignore this email — your password will stay the same.',
  ].join('\n');

  return { subject, html, text, attachments: logoAttachments() };
}

export interface TestEmailInput {
  adminName: string;
  appUrl: string;
}

export function testEmail({ adminName, appUrl }: TestEmailInput): RenderedEmail {
  const safeAppUrl = sanitizeUrl(appUrl);
  const subject = sanitizeSubject('Folio SMTP test email');
  const heading = 'SMTP is working';
  const bodyHtml = [
    paragraph(greeting(adminName)),
    paragraph('This is a test email from your Folio workspace. If you can read this, SMTP email delivery is configured correctly.'),
    infoBox([
      ['Sent at', new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC'],
      ['Workspace', safeAppUrl || 'Folio'],
    ]),
    paragraph('Password reset, welcome, and share-link emails will use the same SMTP connection.', '4px 0 0 0'),
  ].join('');

  const html = renderLayout({
    preheader: 'Test email from your Folio workspace.',
    heading,
    bodyHtml,
    action: safeAppUrl ? { label: 'Open Folio', url: safeAppUrl } : undefined,
    footerReason: 'You received this email because an administrator sent a test email from Folio.',
    appUrl: safeAppUrl,
  });

  const text = [
    `Hi${adminName && adminName.trim() ? ` ${adminName.trim()}` : ' there'},`,
    '',
    'This is a test email from your Folio workspace. If you can read this, SMTP email delivery is configured correctly.',
    '',
    safeAppUrl ? `Open Folio: ${safeAppUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, html, text, attachments: logoAttachments() };
}

export interface ShareNoteEmailInput {
  toName?: string;
  senderName: string;
  noteTitle: string;
  excerpt: string;
  shareUrl: string;
  message?: string;
  expiresAt?: string | Date | null;
  appUrl: string;
}

export function shareNoteEmail({
  toName,
  senderName,
  noteTitle,
  excerpt,
  shareUrl,
  message,
  expiresAt,
  appUrl,
}: ShareNoteEmailInput): RenderedEmail {
  const safeShareUrl = sanitizeUrl(shareUrl);
  const safeAppUrl = sanitizeUrl(appUrl);
  const title = String(noteTitle || '').trim() || 'Untitled Note';
  const sender = String(senderName || '').trim() || 'Someone';
  const subject = sanitizeSubject(`${sender} shared a note with you: ${title}`);
  const heading = `${sender} shared a note with you`;
  const cleanExcerpt = String(excerpt || '').trim().slice(0, 400);

  let expiryLine = '';
  if (expiresAt) {
    const d = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
    if (!Number.isNaN(d.getTime())) {
      expiryLine = `This link expires on ${d.toISOString().slice(0, 10)}.`;
    }
  }

  const bodyHtml = [
    toName && toName.trim() ? paragraph(greeting(toName)) : paragraph('Hi,'),
    paragraph(`<span class="folio-strong" style="color:${COLORS.ink950};font-weight:600;">${escapeHtml(sender)}</span> shared a note with you on Folio:`),
    infoBox([['Note', title]]),
    message && message.trim() ? quoteBox(message.trim()) : '',
    cleanExcerpt
      ? `<tr><td class="folio-muted" style="padding:0 0 14px 0;color:${COLORS.ink500};font-size:13px;line-height:20px;">${escapeHtml(cleanExcerpt)}${String(excerpt || '').trim().length > 400 ? '…' : ''}</td></tr>`
      : '',
    expiryLine ? paragraph(`<span class="folio-muted" style="color:${COLORS.ink500};font-size:12px;">${escapeHtml(expiryLine)}</span>`, '0 0 14px 0') : '',
    paragraph('You do not need a Folio account to read it.', '4px 0 0 0'),
  ].join('');

  const html = renderLayout({
    preheader: `${sender} shared "${title}" with you on Folio.`,
    heading,
    bodyHtml,
    action: safeShareUrl ? { label: 'Read the note', url: safeShareUrl } : undefined,
    actionNote: safeShareUrl
      ? `If the button does not work, copy and paste this link into your browser: ${safeShareUrl}`
      : undefined,
    footerReason: `${sender} sent this note link from Folio. If you were not expecting it, you can ignore this email.`,
    appUrl: safeAppUrl,
  });

  const text = [
    toName && toName.trim() ? `Hi ${toName.trim()},` : 'Hi,',
    '',
    `${sender} shared a note with you on Folio:`,
    '',
    title,
    ...(message && message.trim() ? ['', `"${message.trim()}"`] : []),
    ...(cleanExcerpt ? ['', cleanExcerpt + (String(excerpt || '').trim().length > 400 ? '…' : '')] : []),
    '',
    safeShareUrl ? `Read the note: ${safeShareUrl}` : 'Share link unavailable.',
    ...(expiryLine ? ['', expiryLine] : []),
    '',
    'You do not need a Folio account to read it.',
  ].join('\n');

  return { subject, html, text, attachments: logoAttachments() };
}

export interface UsageWarningEmailInput {
  name: string;
  reason: string;
  message?: string;
  requestCount?: number | null;
  windowLabel?: string;
  appUrl: string;
}

export function usageWarningEmail({
  name,
  reason,
  message,
  requestCount,
  windowLabel,
  appUrl,
}: UsageWarningEmailInput): RenderedEmail {
  const safeAppUrl = sanitizeUrl(appUrl);
  const cleanReason = String(reason || '').trim() || 'Unusual AI request volume detected';
  const cleanMessage = String(message || '').trim().slice(0, 1500);
  const cleanWindow = String(windowLabel || '').trim() || 'recent period';
  const subject = sanitizeSubject('Fair-use notice: AI usage on your Folio account');
  const heading = 'Fair-use notice regarding AI usage';

  const rows: Array<[string, string]> = [['Reason', cleanReason]];
  if (typeof requestCount === 'number' && Number.isFinite(requestCount) && requestCount > 0) {
    rows.push(['Recorded requests', `${Math.round(requestCount).toLocaleString('en-US')} (${cleanWindow})`]);
  }

  const bodyHtml = [
    paragraph(greeting(name)),
    paragraph(
      'An administrator flagged elevated or unusual AI request activity on your Folio workspace account. Please review your usage to help keep AI models fast and reliable for everyone.'
    ),
    infoBox(rows),
    cleanMessage ? quoteBox(cleanMessage) : '',
    paragraph(
      'If this activity was unintentional (for example, an automated loop or repeated retries), please pause it. Continued excessive usage may result in temporary restriction of AI access on your account.',
      '4px 0 0 0'
    ),
  ].join('');

  const html = renderLayout({
    preheader: `Fair-use notice from your Folio workspace administrator: ${cleanReason}`,
    heading,
    bodyHtml,
    action: safeAppUrl ? { label: 'Open Folio', url: safeAppUrl } : undefined,
    footerReason:
      'You received this notice because a Folio workspace administrator reviewed AI usage on your account.',
    appUrl: safeAppUrl,
  });

  const text = [
    `Hi${name && name.trim() ? ` ${name.trim()}` : ''},`,
    '',
    'An administrator flagged elevated or unusual AI request activity on your Folio workspace account.',
    '',
    `Reason: ${cleanReason}`,
    ...(typeof requestCount === 'number' && requestCount > 0
      ? [`Recorded requests: ${Math.round(requestCount)} (${cleanWindow})`]
      : []),
    ...(cleanMessage ? ['', `Note from administrator:`, cleanMessage] : []),
    '',
    'Please review your usage to help keep AI models reliable for everyone. Continued excessive usage may result in temporary restriction of AI access on your account.',
    ...(safeAppUrl ? ['', `Open Folio: ${safeAppUrl}`] : []),
  ].join('\n');

  return { subject, html, text, attachments: logoAttachments() };
}

/** Plain-text excerpt from note Markdown (for share emails). */
export function markdownExcerpt(markdown: string, maxLength = 300): string {
  const text = String(markdown || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*\|?[\s:-]+\|[\s|:-]*$/gm, ' ')
    .replace(/[*_~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength).trimEnd();
}
