import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db';
import {
  createSession,
  hashPasswordAsync,
  isAdminRole,
  normalizeRole,
  pruneExpiredSessions,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/auth';
import { assertSameOrigin, apiError, HttpError, readJson } from '@/lib/api';
import { registerSchema } from '@/lib/validation';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import { normalizeTier } from '@/lib/tiers';
import { getAppOrigin, isEmailConfigured } from '@/lib/email/config';
import { recordEmailDelivery } from '@/lib/email/logs';
import { sendEmail, EmailError } from '@/lib/email/transport';
import { welcomeEmail } from '@/lib/email/templates';
import {
  decideInitialOwnerRole,
  hasWeakBootstrapToken,
  isRegistrationEnabled,
} from '@/lib/registrationPolicy';
import { verifyTurnstileToken } from '@/lib/turnstile';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    if (!isRegistrationEnabled()) {
      throw new HttpError(403, 'Registration is disabled.');
    }
    await enforceRateLimitAsync(req, 'auth:register:ip', { max: 5, windowMs: 60 * 60 * 1000 });

    const { email, password, name: inputName, bootstrapToken, turnstileToken } = await readJson(
      req,
      registerSchema
    );
    await verifyTurnstileToken(req, turnstileToken);
    const name = inputName?.trim() || email.split('@')[0] || 'User';
    const passwordHash = await hashPasswordAsync(password);

    if (hasWeakBootstrapToken()) {
      console.warn(
        '[auth/register] FOLIO_BOOTSTRAP_TOKEN is shorter than 16 characters and will be ignored.'
      );
    }

    const adminEmail = (process.env.FOLIO_ADMIN_EMAIL || '').trim().toLowerCase();
    const adminEmailMatch = Boolean(adminEmail) && email.trim().toLowerCase() === adminEmail;

    const created = await withTransaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('folio_register'))`);

      const existing = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE lower(email) = $1 LIMIT 1`,
        [email]
      );
      if (existing.rows[0]) {
        throw new HttpError(409, 'An account with this email already exists.');
      }

      // Disabled placeholder rows (local owner / orphaned users created by migrations)
      // must not count as real accounts for first-user owner assignment.
      const countRes = await client.query<{ total: string; privileged: string }>(
        `SELECT COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE role IN ('owner', 'admin'))::text AS privileged
         FROM users WHERE password_hash <> '!disabled'`
      );
      const totalRealUsers = Number(countRes.rows[0]?.total || 0);
      const existingPrivileged = Number(countRes.rows[0]?.privileged || 0);
      const decision = decideInitialOwnerRole({
        hasPrivilegedUser: existingPrivileged > 0,
        isFirstRealUser: totalRealUsers === 0,
        adminEmailMatch,
        providedToken: bootstrapToken,
      });

      if (decision.ownerClaimDenied) {
        console.warn(
          `[auth/register] Owner role not granted to ${email}: set FOLIO_BOOTSTRAP_TOKEN ` +
            'and supply it, or sign in as an admin to promote the account.'
        );
      }

      const initialRole = normalizeRole(decision.grantOwner ? 'owner' : 'member', email);

      const inserted = await client.query<{
        id: string;
        email: string;
        name: string;
        role: string;
        tier: string;
      }>(
        `INSERT INTO users (email, name, password_hash, role, tier)
         VALUES ($1, $2, $3, $4, 'personal')
         RETURNING id, email, name, role, tier`,
        [email, name, passwordHash, initialRole]
      );
      return inserted.rows[0];
    });

    const role = normalizeRole(created.role, created.email);
    const tier = normalizeTier(created.tier);
    const token = await createSession(created.id);
    try {
      await pruneExpiredSessions();
    } catch (pruneErr) {
      console.warn(
        '[auth/register] Failed to prune expired sessions:',
        pruneErr instanceof Error ? pruneErr.message : pruneErr
      );
    }

    const res = NextResponse.json({
      user: {
        id: created.id,
        email: created.email,
        name: created.name,
        role,
        tier,
        isAdmin: isAdminRole(role),
        isDefaultLocal: false,
        disabledServices: [],
      },
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());

    // Welcome email is best-effort: a mail failure must never block sign-up.
    if (isEmailConfigured()) {
      try {
        const origin = getAppOrigin(req);
        const rendered = welcomeEmail({ name: created.name, appUrl: origin });
        await sendEmail({
          to: created.email,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          attachments: rendered.attachments,
          category: 'welcome',
          actorUserId: created.id,
          targetUserId: created.id,
        });
      } catch (mailErr) {
        console.warn(
          '[auth/register] Failed to send welcome email:',
          mailErr instanceof EmailError ? mailErr.safeMessage : mailErr instanceof Error ? mailErr.message : mailErr
        );
      }
    } else {
      await recordEmailDelivery({
        category: 'welcome',
        status: 'skipped',
        recipient: created.email,
        subject: 'Welcome to Folio',
        errorCode: 'NOT_CONFIGURED',
        errorSummary: 'SMTP email is not configured (set SMTP_USER and SMTP_PASS).',
        actorUserId: created.id,
        targetUserId: created.id,
      });
    }

    return res;
  } catch (err) {
    if (err && typeof err === 'object' && (err as { code?: string }).code === '23505') {
      return apiError(new HttpError(409, 'An account with this email already exists.'));
    }
    return apiError(err);
  }
}
