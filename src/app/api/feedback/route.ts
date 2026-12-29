import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError } from '@/lib/api';
import { getSessionUser } from '@/lib/auth';
import { getClientIp } from '@/lib/clientIp';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import { verifyTurnstileToken } from '@/lib/turnstile';

export const dynamic = 'force-dynamic';

const submitFeedbackSchema = z.object({
  kind: z.enum(['feature', 'feedback', 'bug']).default('feature'),
  title: z
    .string()
    .trim()
    .min(3, 'Please enter a short summary (at least 3 characters).')
    .max(140, 'Summary must be 140 characters or fewer.'),
  message: z
    .string()
    .trim()
    .min(10, 'Please include a bit more detail (at least 10 characters).')
    .max(2000, 'Details must be 2,000 characters or fewer.'),
  name: z.string().trim().max(100).optional().default(''),
  email: z
    .string()
    .trim()
    .max(160)
    .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), {
      message: 'Please enter a valid email address or leave it blank.',
    })
    .optional()
    .default(''),
  turnstileToken: z.string().max(4096).optional(),
});

export async function POST(req: Request) {
  try {
    await enforceRateLimitAsync(req, 'feedback-submit', {
      max: 5,
      windowMs: 15 * 60_000,
    });

    const body = await req.json().catch(() => null);
    const parsed = submitFeedbackSchema.parse(body);

    await verifyTurnstileToken(req, parsed.turnstileToken);

    await ensureDatabaseReady();

    let userId: string | null = null;
    let senderName = parsed.name;
    let senderEmail = parsed.email.toLowerCase();
    try {
      const sessionUser = await getSessionUser();
      if (sessionUser && !sessionUser.isDefaultLocal) {
        userId = sessionUser.id;
        if (!senderName) senderName = sessionUser.name || '';
        if (!senderEmail) senderEmail = sessionUser.email || '';
      }
    } catch {
      // Anonymous submission from login page is allowed
    }

    const ip = getClientIp(req);
    const cleanIp = ip === 'unknown' ? '' : ip;

    const inserted = await getPool().query<{ id: string }>(
      `INSERT INTO user_feedback (kind, title, message, sender_name, sender_email, user_id, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [parsed.kind, parsed.title, parsed.message, senderName, senderEmail, userId, cleanIp]
    );

    return NextResponse.json(
      { ok: true, id: inserted.rows[0]?.id },
      { status: 201, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return apiError(err);
  }
}
