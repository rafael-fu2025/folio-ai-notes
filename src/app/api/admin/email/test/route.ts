import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import { adminEmailTestSchema } from '@/lib/validation';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { getAppOrigin, isEmailConfigured, maskEmailConfig } from '@/lib/email/config';
import { recordEmailDelivery } from '@/lib/email/logs';
import { EmailError, isPlausibleEmail, sendEmail } from '@/lib/email/transport';
import { testEmail } from '@/lib/email/templates';

export const dynamic = 'force-dynamic';

/** GET — masked email/SMTP status (password never included). */
export async function GET() {
  try {
    await requireAdminUser();
    return NextResponse.json({ email: maskEmailConfig() });
  } catch (err) {
    return apiError(err);
  }
}

/**
 * POST — send a test email using the SMTP settings from .env.local.
 * Recipient defaults to the signed-in admin's email address.
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    await enforceRateLimitKeyAsync(`admin:email-test:${admin.id}`, {
      max: 10,
      windowMs: 60_000,
    });

    const body = await readJson(req, adminEmailTestSchema);
    const to = body.to || admin.email;
    if (!isPlausibleEmail(to)) {
      return NextResponse.json(
        { ok: false, message: 'Enter a valid recipient email address.' },
        { status: 400 }
      );
    }
    if (!isEmailConfigured()) {
      await recordEmailDelivery({
        category: 'test',
        status: 'skipped',
        recipient: to,
        subject: 'Folio test email',
        errorCode: 'NOT_CONFIGURED',
        errorSummary:
          'Email is not configured. Set SMTP_USER and SMTP_PASS in .env.local and restart the server.',
        actorUserId: admin.id,
      });
      return NextResponse.json(
        {
          ok: false,
          message:
            'Email is not configured. Set SMTP_USER and SMTP_PASS in .env.local and restart the server.',
        },
        { status: 400 }
      );
    }

    const origin = getAppOrigin(req);
    const rendered = testEmail({ adminName: admin.name || 'Admin', appUrl: origin });
    try {
      await sendEmail({
        to,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        attachments: rendered.attachments,
        category: 'test',
        actorUserId: admin.id,
      });
      return NextResponse.json({ ok: true, message: `Test email sent to ${to}.` });
    } catch (mailErr) {
      const message =
        mailErr instanceof EmailError
          ? mailErr.safeMessage
          : 'Could not send the test email. Check the SMTP settings.';
      return NextResponse.json({ ok: false, message }, { status: 400 });
    }
  } catch (err) {
    return apiError(err);
  }
}
