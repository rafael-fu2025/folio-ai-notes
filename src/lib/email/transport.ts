import nodemailer from 'nodemailer';
import type Mail from 'nodemailer/lib/mailer';
import {
  describeSmtpError,
  getEmailConfig,
  isEmailConfigured,
  type EmailConfig,
} from './config';
import { recordEmailDelivery, type EmailCategory } from './logs';

export interface EmailAttachment {
  filename: string;
  content: Buffer | string;
  contentType?: string;
  cid?: string;
}

export interface SendEmailInput {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
  replyTo?: string;
  /** Semantic category recorded in email_delivery_logs (metadata only). */
  category?: EmailCategory;
  /** User who initiated the email, if applicable. */
  actorUserId?: string | null;
  /** Target user account for the email, if applicable. */
  targetUserId?: string | null;
}

export interface SendEmailResult {
  ok: true;
  messageId: string;
  accepted: string[];
}

/** Typed email failure carrying an admin-safe message. */
export class EmailError extends Error {
  readonly code: string;
  readonly safeMessage: string;

  constructor(message: string, opts?: { code?: string; safeMessage?: string; cause?: unknown }) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'EmailError';
    this.code = opts?.code || 'EMAIL_ERROR';
    this.safeMessage = opts?.safeMessage || describeSmtpError(opts?.cause ?? { message });
  }
}

type Transporter = Pick<Mail, 'sendMail' | 'verify' | 'close'>;

let cachedTransporter: { key: string; transporter: Transporter } | null = null;
let transporterFactory: ((config: EmailConfig) => Transporter) | null = null;

function configKey(config: EmailConfig): string {
  return [config.host, config.port, config.secure, config.user, config.pass].join('|');
}

function defaultTransporterFactory(config: EmailConfig): Transporter {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    // Gmail App Passwords are accepted as the auth password. No OAuth here.
    auth: { user: config.user, pass: config.pass },
    pool: true,
    maxConnections: 3,
    maxMessages: 50,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  }) as unknown as Transporter;
}

function getTransporter(config: EmailConfig): Transporter {
  const key = configKey(config);
  if (cachedTransporter && cachedTransporter.key === key) return cachedTransporter.transporter;
  if (cachedTransporter) {
    try {
      cachedTransporter.transporter.close?.();
    } catch {
      // ignore close errors
    }
  }
  const transporter = (transporterFactory ?? defaultTransporterFactory)(config);
  cachedTransporter = { key, transporter };
  return transporter;
}

/** Test hook: inject a fake transporter factory (pass null to restore the default). */
export function setEmailTransportFactoryForTests(
  factory: ((config: EmailConfig) => Transporter) | null
): void {
  transporterFactory = factory;
  if (cachedTransporter) {
    try {
      cachedTransporter.transporter.close?.();
    } catch {
      // ignore
    }
    cachedTransporter = null;
  }
}

/** Test hook: drop the cached transporter so config changes take effect. */
export function resetEmailTransport(): void {
  if (cachedTransporter) {
    try {
      cachedTransporter.transporter.close?.();
    } catch {
      // ignore
    }
    cachedTransporter = null;
  }
}

/** Strip CR/LF so a subject cannot inject extra headers. */
export function sanitizeSubject(subject: string): string {
  const clean = String(subject || '').replace(/[\r\n]+/g, ' ').trim();
  return clean.length > 200 ? `${clean.slice(0, 197)}…` : clean;
}

/** Validate a recipient address (defence in depth; inputs are also zod-validated). */
export function isPlausibleEmail(value: string): boolean {
  const raw = String(value || '');
  if (/[\r\n<>]/.test(raw)) return false;
  const v = raw.trim();
  if (!v || v.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}

/**
 * Send one email through the configured SMTP transport.
 * Throws EmailError with an admin-safe message on failure.
 */
export async function sendEmail(
  input: SendEmailInput,
  config: EmailConfig = getEmailConfig()
): Promise<SendEmailResult> {
  const startedAt = Date.now();
  const category = input.category ?? 'other';
  const rawRecipients = (Array.isArray(input.to) ? input.to : [input.to])
    .map((r) => String(r || '').trim())
    .filter(Boolean);
  const rawSubject = sanitizeSubject(input.subject);

  if (!isEmailConfigured(config)) {
    const safeMessage =
      'Email is not configured. Set SMTP_USER and SMTP_PASS in .env.local and restart the server.';
    await recordEmailDelivery({
      category,
      status: 'skipped',
      recipient: rawRecipients,
      subject: rawSubject,
      errorCode: 'NOT_CONFIGURED',
      errorSummary: safeMessage,
      latencyMs: Date.now() - startedAt,
      actorUserId: input.actorUserId,
      targetUserId: input.targetUserId,
    });
    throw new EmailError('Email is not configured.', {
      code: 'NOT_CONFIGURED',
      safeMessage,
    });
  }

  const recipients = rawRecipients;
  if (recipients.length === 0 || recipients.some((r) => !isPlausibleEmail(r))) {
    const safeMessage = 'Enter a valid recipient email address.';
    await recordEmailDelivery({
      category,
      status: 'failed',
      recipient: recipients,
      subject: rawSubject,
      errorCode: 'INVALID_RECIPIENT',
      errorSummary: safeMessage,
      latencyMs: Date.now() - startedAt,
      actorUserId: input.actorUserId,
      targetUserId: input.targetUserId,
    });
    throw new EmailError('Invalid recipient address.', {
      code: 'INVALID_RECIPIENT',
      safeMessage,
    });
  }

  const subject = rawSubject;
  if (!subject) {
    const safeMessage = 'Email subject is required.';
    await recordEmailDelivery({
      category,
      status: 'failed',
      recipient: recipients,
      subject: '',
      errorCode: 'INVALID_SUBJECT',
      errorSummary: safeMessage,
      latencyMs: Date.now() - startedAt,
      actorUserId: input.actorUserId,
      targetUserId: input.targetUserId,
    });
    throw new EmailError('Email subject is required.', {
      code: 'INVALID_SUBJECT',
      safeMessage,
    });
  }

  const message: Mail.Options = {
    from: config.from,
    to: recipients.join(', '),
    subject,
    html: input.html,
    text: input.text,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...(input.attachments && input.attachments.length > 0
      ? {
          attachments: input.attachments.map((a) => ({
            filename: a.filename,
            content: a.content,
            ...(a.contentType ? { contentType: a.contentType } : {}),
            ...(a.cid ? { cid: a.cid } : {}),
          })),
        }
      : {}),
  };

  try {
    const transporter = getTransporter(config);
    const info = (await transporter.sendMail(message)) as {
      messageId?: string;
      accepted?: unknown;
      rejected?: unknown;
    };
    const messageId = String(info?.messageId || '');
    const accepted = Array.isArray(info?.accepted) ? info.accepted.map(String) : recipients;
    const rejected = Array.isArray(info?.rejected) ? info.rejected.map(String) : [];

    if (accepted.length === 0 && rejected.length > 0) {
      const safeMessage = `Mail server rejected recipient(s): ${rejected.join(', ')}`;
      await recordEmailDelivery({
        category,
        status: 'failed',
        recipient: rejected,
        subject,
        messageId,
        errorCode: 'RECIPIENT_REJECTED',
        errorSummary: safeMessage,
        latencyMs: Date.now() - startedAt,
        actorUserId: input.actorUserId,
        targetUserId: input.targetUserId,
      });
      throw new EmailError(safeMessage, {
        code: 'RECIPIENT_REJECTED',
        safeMessage,
      });
    }

    await recordEmailDelivery({
      category,
      status: 'sent',
      recipient: accepted,
      subject,
      messageId,
      errorCode: rejected.length > 0 ? 'PARTIAL_REJECT' : '',
      errorSummary:
        rejected.length > 0 ? `Partially rejected: ${rejected.join(', ')}` : '',
      latencyMs: Date.now() - startedAt,
      actorUserId: input.actorUserId,
      targetUserId: input.targetUserId,
    });

    return {
      ok: true,
      messageId,
      accepted,
    };
  } catch (err) {
    if (err instanceof EmailError) {
      throw err;
    }
    const safeMessage = describeSmtpError(err);
    const code =
      (err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : '') || 'SEND_FAILED';
    await recordEmailDelivery({
      category,
      status: 'failed',
      recipient: recipients,
      subject,
      errorCode: code,
      errorSummary: safeMessage,
      latencyMs: Date.now() - startedAt,
      actorUserId: input.actorUserId,
      targetUserId: input.targetUserId,
    });
    throw new EmailError(`Failed to send email: ${safeMessage}`, {
      code,
      safeMessage,
      cause: err,
    });
  }
}

/** Verify the SMTP connection/credentials without sending a message. */
export async function verifyEmailConnection(
  config: EmailConfig = getEmailConfig()
): Promise<{ ok: boolean; message: string }> {
  if (!isEmailConfigured(config)) {
    return {
      ok: false,
      message: 'Email is not configured. Set SMTP_USER and SMTP_PASS in .env.local and restart the server.',
    };
  }
  try {
    const transporter = getTransporter(config);
    await transporter.verify();
    return { ok: true, message: 'SMTP connection and credentials are valid.' };
  } catch (err) {
    return { ok: false, message: describeSmtpError(err) };
  }
}
