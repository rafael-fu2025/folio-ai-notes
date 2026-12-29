import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { requireAdminUser, revokeUserSessions } from '@/lib/auth';
import { isPlaceholderUser } from '@/lib/serviceGuards';
import { writeAuditLog } from '@/lib/auditLog';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import {
  assertSameOrigin,
  apiError,
  HttpError,
  NotFoundError,
  parseUuidParam,
} from '@/lib/api';

/** POST /api/admin/users/[id]/revoke-sessions — sign a user out of every device. */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    await enforceRateLimitKeyAsync(`admin:users:mutate:${admin.id}`, {
      max: 60,
      windowMs: 60_000,
    });
    const targetId = parseUuidParam((await context.params).id);

    await ensureDatabaseReady();
    const found = await getPool().query<{ id: string; email: string; password_hash: string }>(
      `SELECT id, email, password_hash FROM users WHERE id = $1`,
      [targetId]
    );
    const target = found.rows[0];
    if (!target) throw new NotFoundError('User not found.');
    if (isPlaceholderUser(target)) {
      throw new HttpError(400, 'System accounts cannot be modified.');
    }

    const revoked = await revokeUserSessions(targetId);
    await writeAuditLog(admin.id, 'user.sessions_revoked', 'user', targetId, {
      email: target.email,
      revoked,
    });
    return NextResponse.json({ ok: true, revoked });
  } catch (err) {
    return apiError(err);
  }
}
