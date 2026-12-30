import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  apiError,
  assertSameOrigin,
  HttpError,
  NotFoundError,
  parseUuidParam,
  readJson,
} from '@/lib/api';
import { writeAuditLog } from '@/lib/auditLog';
import { requireAdminUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getAppOrigin, isEmailConfigured } from '@/lib/email/config';
import { recordEmailDelivery } from '@/lib/email/logs';
import { usageWarningEmail } from '@/lib/email/templates';
import { EmailError, sendEmail } from '@/lib/email/transport';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { isPlaceholderUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

const warnUsageSchema = z.object({
  reason: z.string().trim().min(1, 'Select or enter a warning reason.').max(200),
  message: z.string().trim().max(1500).optional(),
  requestCount: z.number().int().min(0).max(10_000_000).nullable().optional(),
  windowLabel: z.string().trim().max(64).optional(),
});

/**
 * POST /api/admin/users/[id]/warn-usage — send a fair-use / abuse warning email
 * to a user and record the warning in audit_logs.
 */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    await enforceRateLimitKeyAsync(`admin:users:warn:${admin.id}`, {
      max: 30,
      windowMs: 60 * 60_000,
    });
    const targetId = parseUuidParam((await context.params).id);
    const body = await readJson(req, warnUsageSchema, 16_384);

    if (!isEmailConfigured()) {
      await recordEmailDelivery({
        category: 'usage_warning',
        status: 'skipped',
        recipient: '',
        subject: 'Notice regarding your Folio AI usage',
        errorCode: 'NOT_CONFIGURED',
        errorSummary: 'Email is not configured. Configure SMTP credentials to send usage warnings.',
        actorUserId: admin.id,
        targetUserId: targetId,
      });
      throw new HttpError(
        503,
        'Email is not configured. Configure SMTP credentials to send usage warnings.'
      );
    }

    await ensureDatabaseReady();
    const found = await getPool().query<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
    }>(`SELECT id, email, name, password_hash FROM users WHERE id = $1`, [targetId]);
    const target = found.rows[0];
    if (!target) throw new NotFoundError('User not found.');
    if (isPlaceholderUser(target)) {
      throw new HttpError(400, 'System accounts cannot receive warning emails.');
    }

    const origin = getAppOrigin(req);
    const rendered = usageWarningEmail({
      name: target.name,
      reason: body.reason,
      message: body.message,
      requestCount: body.requestCount ?? null,
      windowLabel: body.windowLabel,
      appUrl: origin,
    });

    try {
      await sendEmail({
        to: target.email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        attachments: rendered.attachments,
        category: 'usage_warning',
        actorUserId: admin.id,
        targetUserId: target.id,
      });
    } catch (mailErr) {
      console.warn(
        '[admin/warn-usage] Failed to send usage warning email:',
        mailErr instanceof EmailError
          ? mailErr.safeMessage
          : mailErr instanceof Error
          ? mailErr.message
          : mailErr
      );
      throw new HttpError(502, 'Could not send the warning email. Check the SMTP settings.');
    }

    await writeAuditLog(admin.id, 'user.usage_warning', 'user', target.id, {
      email: target.email,
      reason: body.reason,
      ...(body.requestCount != null ? { requestCount: body.requestCount } : {}),
      ...(body.windowLabel ? { windowLabel: body.windowLabel } : {}),
      ...(body.message ? { message: body.message.slice(0, 300) } : {}),
    });

    return NextResponse.json({ ok: true, sentTo: target.email });
  } catch (err) {
    return apiError(err);
  }
}
