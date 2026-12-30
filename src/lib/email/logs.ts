import { getPool } from '@/lib/db';
import {
  EMAIL_CATEGORIES,
  EMAIL_CATEGORY_LABELS,
  EMAIL_DELIVERY_STATUSES,
  normalizeEmailCategory,
  type EmailCategory,
  type EmailDeliveryStatus,
} from './logTypes';

export {
  EMAIL_CATEGORIES,
  EMAIL_CATEGORY_LABELS,
  EMAIL_DELIVERY_STATUSES,
  normalizeEmailCategory,
  type EmailCategory,
  type EmailDeliveryStatus,
};

export interface EmailDeliveryLogInput {
  category?: EmailCategory | string | null;
  status: EmailDeliveryStatus;
  recipient: string | string[];
  subject?: string | null;
  messageId?: string | null;
  errorCode?: string | null;
  errorSummary?: string | null;
  latencyMs?: number | null;
  actorUserId?: string | null;
  targetUserId?: string | null;
}

export interface NormalizedEmailDeliveryLog {
  category: EmailCategory;
  status: EmailDeliveryStatus;
  recipient: string;
  subject: string;
  messageId: string;
  errorCode: string;
  errorSummary: string;
  latencyMs: number;
  actorUserId: string | null;
  targetUserId: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Strip newlines, sensitive tokens/URL query secrets, and cap length so
 * delivery logs stay metadata-only and admin-safe.
 */
export function sanitizeEmailLogText(raw: string | null | undefined, maxLen = 240): string {
  if (!raw) return '';
  return String(raw)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/([?&]token=)[^&\s]+/gi, '$1[redacted]')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function normalizeEmailDeliveryLog(
  input: EmailDeliveryLogInput
): NormalizedEmailDeliveryLog {
  const recipients = (Array.isArray(input.recipient) ? input.recipient : [input.recipient])
    .map((r) => String(r || '').replace(/[\r\n]+/g, ' ').trim())
    .filter(Boolean)
    .join(', ')
    .slice(0, 320);

  const status: EmailDeliveryStatus =
    input.status === 'sent' || input.status === 'failed' || input.status === 'skipped'
      ? input.status
      : 'failed';

  const latencyMs =
    typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs)
      ? Math.max(0, Math.min(3_600_000, Math.round(input.latencyMs)))
      : 0;

  return {
    category: normalizeEmailCategory(input.category),
    status,
    recipient: recipients,
    subject: sanitizeEmailLogText(input.subject, 200),
    messageId: sanitizeEmailLogText(input.messageId, 200),
    errorCode: sanitizeEmailLogText(input.errorCode, 64),
    errorSummary: sanitizeEmailLogText(input.errorSummary, 240),
    latencyMs,
    actorUserId:
      typeof input.actorUserId === 'string' && UUID_RE.test(input.actorUserId)
        ? input.actorUserId
        : null,
    targetUserId:
      typeof input.targetUserId === 'string' && UUID_RE.test(input.targetUserId)
        ? input.targetUserId
        : null,
  };
}

type TestRecorder = (entry: NormalizedEmailDeliveryLog) => void | Promise<void>;
let testRecorder: TestRecorder | null = null;

/** Test hook: capture delivery log entries without hitting PostgreSQL. */
export function setEmailLogRecorderForTests(recorder: TestRecorder | null): void {
  testRecorder = recorder;
}

/**
 * Persist one outgoing email delivery record.
 * Never throws and never stores email bodies, reset tokens, share URLs, or passwords.
 */
export async function recordEmailDelivery(input: EmailDeliveryLogInput): Promise<void> {
  const entry = normalizeEmailDeliveryLog(input);

  if (testRecorder) {
    try {
      await testRecorder(entry);
    } catch {
      // ignore test recorder failures
    }
    return;
  }

  // Never hit Postgres during unit tests or when no DB URL is configured.
  if (process.env.VITEST === 'true' || !process.env.DATABASE_URL) return;

  try {
    const pool = getPool();
    await pool.query(
      `INSERT INTO email_delivery_logs
         (category, status, recipient, subject, message_id, error_code, error_summary, latency_ms, actor_user_id, target_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        entry.category,
        entry.status,
        entry.recipient,
        entry.subject,
        entry.messageId,
        entry.errorCode,
        entry.errorSummary,
        entry.latencyMs,
        entry.actorUserId,
        entry.targetUserId,
      ]
    );
    // Probabilistic rolling retention (90 days) to keep storage lean.
    if (Math.random() < 0.02) {
      await pool.query(
        `DELETE FROM email_delivery_logs WHERE created_at < now() - interval '90 days'`
      );
    }
  } catch {
    // Delivery logging is strictly best-effort and must never break email flows.
  }
}
