import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { requireAdminUser } from '@/lib/auth';
import { isPlaceholderUser } from '@/lib/serviceGuards';
import { writeAuditLog } from '@/lib/auditLog';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { getAppOrigin, isEmailConfigured } from '@/lib/email/config';
import { recordEmailDelivery } from '@/lib/email/logs';
import { sendEmail, EmailError } from '@/lib/email/transport';
import { passwordResetEmail } from '@/lib/email/templates';
import {
  RESET_TOKEN_TTL_MINUTES,
  generateResetToken,
  hashResetToken,
  resetTokenExpiry,
} from '@/lib/passwordReset';
import {
  assertSameOrigin,
  apiError,
  HttpError,
  NotFoundError,
  parseUuidParam,
} from '@/lib/api';

/**
 * POST /api/admin/users/[id]/reset-password — generate a single-use reset link
 * for the target user and email it (reusing the forgot-password flow's token
 * storage and template).
 */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    await enforceRateLimitKeyAsync(`admin:users:reset:${admin.id}`, {
      max: 10,
      windowMs: 60_000,
    });
    const targetId = parseUuidParam((await context.params).id);

    if (!isEmailConfigured()) {
      await recordEmailDelivery({
        category: 'admin_password_reset',
        status: 'skipped',
        recipient: '',
        subject: 'Reset your Folio password',
        errorCode: 'NOT_CONFIGURED',
        errorSummary: 'Email is not configured. Add SMTP credentials in .env.local.',
        actorUserId: admin.id,
        targetUserId: targetId,
      });
      throw new HttpError(503, 'Email is not configured. Add SMTP credentials in .env.local.');
    }

    await ensureDatabaseReady();
    const found = await getPool().query<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
      disabled_at: Date | null;
    }>(`SELECT id, email, name, password_hash, disabled_at FROM users WHERE id = $1`, [targetId]);
    const target = found.rows[0];
    if (!target) throw new NotFoundError('User not found.');
    if (isPlaceholderUser(target)) {
      throw new HttpError(400, 'System accounts cannot be modified.');
    }
    if (target.disabled_at) {
      throw new HttpError(400, 'Enable this account before sending a password reset.');
    }

    const rawToken = generateResetToken();
    const tokenHash = hashResetToken(rawToken);
    const expiresAt = resetTokenExpiry();
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`,
        [target.id]
      );
      await client.query(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
        [target.id, tokenHash, expiresAt.toISOString()]
      );
    });

    const origin = getAppOrigin(req);
    const resetUrl = `${origin}/reset-password?token=${encodeURIComponent(rawToken)}`;
    const rendered = passwordResetEmail({
      name: target.name,
      resetUrl,
      expiresMinutes: RESET_TOKEN_TTL_MINUTES,
      appUrl: origin,
    });
    try {
      await sendEmail({
        to: target.email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        attachments: rendered.attachments,
        category: 'admin_password_reset',
        actorUserId: admin.id,
        targetUserId: target.id,
      });
    } catch (mailErr) {
      console.warn(
        '[admin/reset-password] Failed to send reset email:',
        mailErr instanceof EmailError
          ? mailErr.safeMessage
          : mailErr instanceof Error
          ? mailErr.message
          : mailErr
      );
      throw new HttpError(502, 'Could not send the password reset email. Check the SMTP settings.');
    }

    await writeAuditLog(admin.id, 'user.password_reset', 'user', target.id, {
      email: target.email,
    });
    return NextResponse.json({ ok: true, sentTo: target.email });
  } catch (err) {
    return apiError(err);
  }
}
