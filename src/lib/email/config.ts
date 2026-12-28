/**
 * SMTP email configuration (Google Gmail by default).
 *
 * Credentials live only in environment variables (.env.local) — no third-party
 * email service and no database settings. The Google account must use an App
 * Password (requires 2-Step Verification).
 */

export type EmailEnv = Record<string, string | undefined>;
export const DEFAULT_SMTP_HOST = 'smtp.gmail.com';
export const DEFAULT_SMTP_PORT = 465;
export const DEFAULT_FROM_NAME = 'Folio';

export interface EmailConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  /** Public base URL for links in emails (no trailing slash); empty = request origin. */
  appUrl: string;
  /** Hosted logo URL (e.g. Cloudinary). Empty = embed public/logo-light.png as CID attachment. */
  logoUrl: string;
  /** Optional hosted logo URL used in dark mode (prefers-color-scheme: dark). */
  logoDarkUrl: string;
}

export interface MaskedEmailConfig {
  configured: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  from: string;
  appUrl: string;
  logoUrl: string;
  logoDarkUrl: string;
  hasPassword: boolean;
  /** Env variable names still needed to make email work. */
  missing: string[];
}

function parseBool(raw: string | undefined | null): boolean | null {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return null;
  if (['true', '1', 'yes', 'on'].includes(v)) return true;
  if (['false', '0', 'no', 'off'].includes(v)) return false;
  return null;
}

function parsePort(raw: string | undefined | null, fallback: number): number {
  const n = Number.parseInt(String(raw ?? '').trim(), 10);
  if (!Number.isFinite(n) || n < 1 || n > 65535) return fallback;
  return n;
}

/** Trim a base URL and strip trailing slashes. Invalid URLs fall back to ''. */
export function normalizeAppUrl(raw: string | undefined | null): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/** Validate a hosted email logo URL (http/https only); invalid URLs fall back to ''. */
export function normalizeEmailLogoUrl(raw: string | undefined | null): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.toString();
  } catch {
    return '';
  }
}

/** Gmail App Passwords are shown with spaces ("abcd efgh ijkl mnop"); strip them. */
export function normalizeAppPassword(raw: string | undefined | null): string {
  return String(raw ?? '').replace(/\s+/g, '');
}

export function getEmailConfig(env: EmailEnv = process.env): EmailConfig {
  const host = String(env.SMTP_HOST ?? '').trim() || DEFAULT_SMTP_HOST;
  const port = parsePort(env.SMTP_PORT, DEFAULT_SMTP_PORT);
  const secureFlag = parseBool(env.SMTP_SECURE);
  const secure = secureFlag !== null ? secureFlag : port === 465;
  const user = String(env.SMTP_USER ?? '').trim();
  const pass = normalizeAppPassword(env.SMTP_PASS);
  const fromRaw = String(env.SMTP_FROM ?? '').trim();
  const from = fromRaw || (user ? `"${DEFAULT_FROM_NAME}" <${user}>` : `"${DEFAULT_FROM_NAME}"`);
  const appUrl = normalizeAppUrl(env.FOLIO_APP_URL);
  const logoUrl = normalizeEmailLogoUrl(env.EMAIL_LOGO_URL);
  const logoDarkUrl = normalizeEmailLogoUrl(env.EMAIL_LOGO_DARK_URL);
  return { host, port, secure, user, pass, from, appUrl, logoUrl, logoDarkUrl };
}

/** Which required env variables are missing (for admin status hints). */
export function missingEmailEnv(config: EmailConfig): string[] {
  const missing: string[] = [];
  if (!config.host) missing.push('SMTP_HOST');
  if (!config.user) missing.push('SMTP_USER');
  if (!config.pass) missing.push('SMTP_PASS');
  return missing;
}

/** Whether sending email is possible with the current environment. */
export function isEmailConfigured(config: EmailConfig = getEmailConfig()): boolean {
  return Boolean(config.host && config.user && config.pass);
}

/** Safe config for the Admin Console — the password is never included. */
export function maskEmailConfig(config: EmailConfig = getEmailConfig()): MaskedEmailConfig {
  const missing = missingEmailEnv(config);
  return {
    configured: isEmailConfigured(config),
    host: config.host,
    port: config.port,
    secure: config.secure,
    user: config.user,
    from: config.from,
    appUrl: config.appUrl,
    logoUrl: config.logoUrl,
    logoDarkUrl: config.logoDarkUrl,
    hasPassword: Boolean(config.pass),
    missing,
  };
}

/**
 * Public origin used for links in emails. Prefers FOLIO_APP_URL, then the
 * request's forwarded headers, then the request URL origin.
 */
export function getAppOrigin(req?: Request, env: EmailEnv = process.env): string {
  const configured = normalizeAppUrl(env.FOLIO_APP_URL);
  if (configured) return configured;
  if (req) {
    const headers = req.headers;
    const proto =
      headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
      (() => {
        try {
          return new URL(req.url).protocol.replace(':', '');
        } catch {
          return 'http';
        }
      })();
    const host = headers.get('x-forwarded-host')?.split(',')[0]?.trim() || headers.get('host');
    if (host) {
      return `${proto === 'https' ? 'https' : 'http'}://${host}`;
    }
    try {
      return new URL(req.url).origin;
    } catch {
      // fall through
    }
  }
  return 'http://localhost:3000';
}

/** Error codes/messages from nodemailer or Gmail that point to bad credentials. */
function isAuthError(err: { code?: unknown; responseCode?: unknown; message?: unknown }): boolean {
  const code = String(err.code || '').toUpperCase();
  const responseCode = Number(err.responseCode || 0);
  const message = String(err.message || '').toLowerCase();
  return (
    code === 'EAUTH' ||
    responseCode === 535 ||
    responseCode === 534 ||
    message.includes('invalid login') ||
    message.includes('username and password not accepted') ||
    message.includes('application-specific password') ||
    message.includes('authentication failed')
  );
}

/**
 * Turn an SMTP/nodemailer error into a clear, safe message for admins.
 * Never includes the password or raw stack traces.
 */
export function describeSmtpError(err: unknown): string {
  const e = (err || {}) as { code?: unknown; responseCode?: unknown; message?: unknown; command?: unknown };
  const code = String(e.code || '').toUpperCase();
  const message = String(e.message || '');

  if (isAuthError(e)) {
    return 'Gmail rejected the credentials. Check SMTP_USER (full Gmail address) and SMTP_PASS (the 16-character Google App Password). 2-Step Verification must be enabled on the Google account.';
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'Could not find the SMTP host. Check SMTP_HOST (for Gmail use smtp.gmail.com).';
  }
  if (code === 'ECONNECTION' || code === 'ESOCKET' || code === 'ETIMEDOUT' || code === 'ECONNREFUSED' || code === 'ETIMEOUT') {
    return 'Could not connect to the SMTP server. Check SMTP_HOST and SMTP_PORT (Gmail: port 465 with SMTP_SECURE=true, or 587 with SMTP_SECURE=false) and that the network allows outbound SMTP.';
  }
  if (code === 'EENVELOPE' || code === 'EMESSAGE') {
    return 'The email was rejected by the mail server. Check the recipient address and the SMTP_FROM / SMTP_USER addresses.';
  }
  if (/self signed certificate|certificate/i.test(message)) {
    return 'The SMTP server presented an invalid TLS certificate. Check SMTP_HOST and SMTP_PORT (Gmail: smtp.gmail.com, 465).';
  }
  if (/missing credentials|not configured/i.test(message)) {
    return 'Email is not configured yet. Set SMTP_USER and SMTP_PASS in .env.local and restart the server.';
  }
  return 'Could not send the email. Check the SMTP settings in .env.local and try again.';
}
