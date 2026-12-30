import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { assertSameOrigin, apiError, readJson } from '@/lib/api';
import { forgotPasswordSchema } from '@/lib/validation';
import { enforceRateLimitAsync, enforceRateLimitKeyAsync } from '@/lib/rateLimit';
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
import { verifyTurnstileToken } from '@/lib/turnstile';

export const dynamic = 'force-dynamic';

const GENERIC_MESSAGE =
  'If an account exists for that email, a password reset link is on its way.';

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    await enforceRateLimitAsync(req, 'auth:forgot:ip', { max: 5, windowMs: 15 * 60 * 1000 });
    const { email, turnstileToken } = await readJson(req, forgotPasswordSchema);
    await verifyTurnstileToken(req, turnstileToken);
    await enforceRateLimitKeyAsync(`auth:forgot:email:${email}`, {
      max: 3,
      windowMs: 15 * 60 * 1000,
    });

    const configured = isEmailConfigured();
    await ensureDatabaseReady();
    const pool = getPool();
    const found = await pool.query<{ id: string; email: string; name: string }>(
      `SELECT id, email, name FROM users WHERE lower(email) = $1 AND disabled_at IS NULL LIMIT 1`,
      [email]
    );
    const user = found.rows[0];
    if (configured) {
      if (user) {
        const rawToken = generateResetToken();
        const tokenHash = hashResetToken(rawToken);
        const expiresAt = resetTokenExpiry();
        await withTransaction(async (client) => {
          // Only the newest link works: retire any earlier unused tokens.
          await client.query(
            `UPDATE password_reset_tokens
             SET used_at = now()
             WHERE user_id = $1 AND used_at IS NULL`,
            [user.id]
          );
          await client.query(
            `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
             VALUES ($1, $2, $3)`,
            [user.id, tokenHash, expiresAt.toISOString()]
          );
        });

        const origin = getAppOrigin(req);
        const resetUrl = `${origin}/reset-password?token=${encodeURIComponent(rawToken)}`;
        const rendered = passwordResetEmail({
          name: user.name,
          resetUrl,
          expiresMinutes: RESET_TOKEN_TTL_MINUTES,
          appUrl: origin,
        });
        try {
          await sendEmail({
            to: user.email,
            subject: rendered.subject,
            html: rendered.html,
            text: rendered.text,
            attachments: rendered.attachments,
            category: 'password_reset',
            actorUserId: user.id,
            targetUserId: user.id,
          });
        } catch (mailErr) {
          // Never reveal delivery failures to anonymous callers; log for admins.
          console.warn(
            '[auth/forgot-password] Failed to send reset email:',
            mailErr instanceof EmailError ? mailErr.safeMessage : mailErr instanceof Error ? mailErr.message : mailErr
          );
        }
      }
    } else {
      if (user) {
        await recordEmailDelivery({
          category: 'password_reset',
          status: 'skipped',
          recipient: user.email,
          subject: 'Reset your Folio password',
          errorCode: 'NOT_CONFIGURED',
          errorSummary: 'SMTP email is not configured (set SMTP_USER and SMTP_PASS).',
          actorUserId: user.id,
          targetUserId: user.id,
        });
      }
      console.warn(
        '[auth/forgot-password] Password reset requested but SMTP email is not configured (set SMTP_USER and SMTP_PASS).'
      );
    }

    return NextResponse.json({
      ok: true,
      message: GENERIC_MESSAGE,
      ...(process.env.NODE_ENV !== 'production' ? { emailConfigured: configured } : {}),
    });
  } catch (err) {
    return apiError(err);
  }
}
