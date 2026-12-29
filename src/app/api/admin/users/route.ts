import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { hashPasswordAsync, normalizeRole, requireAdminUser } from '@/lib/auth';
import { normalizeTier } from '@/lib/tiers';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { assertSameOrigin, apiError, HttpError, readJson } from '@/lib/api';

const adminCreateUserSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  password: z.string().min(10, 'Password must be at least 10 characters.').max(128),
  role: z.enum(['admin', 'member']).optional().default('member'),
  tier: z.enum(['personal', 'pro', 'team']).optional().default('personal'),
});

async function writeAuditLog(
  actorId: string,
  action: string,
  targetId: string,
  metadata: Record<string, unknown>
): Promise<void> {
  try {
    await getPool().query(
      `INSERT INTO audit_logs (actor_user_id, action, target_type, target_id, metadata)
       VALUES ($1, $2, 'user', $3, $4::jsonb)`,
      [actorId, action, targetId, JSON.stringify(metadata)]
    );
  } catch (err) {
    console.warn(
      '[admin/users] Failed to write audit log:',
      err instanceof Error ? err.message : err
    );
  }
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    await enforceRateLimitKeyAsync(`admin:users:create:${admin.id}`, {
      max: 30,
      windowMs: 60_000,
    });

    const body = await readJson(req, adminCreateUserSchema);
    const { email, password, role, tier } = body;
    const name = body.name?.trim() || email.split('@')[0] || 'User';

    await ensureDatabaseReady();
    const pool = getPool();

    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE lower(email) = $1 LIMIT 1`,
      [email]
    );
    if (existing.rows[0]) {
      throw new HttpError(409, 'An account with this email already exists.');
    }

    const passwordHash = await hashPasswordAsync(password);
    const created = await pool.query<{
      id: string;
      email: string;
      name: string;
      role: string;
      tier: string;
      created_at: Date;
    }>(
      `INSERT INTO users (email, name, password_hash, role, tier)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, email, name, role, tier, created_at`,
      [email, name, passwordHash, role, tier]
    );

    const u = created.rows[0];
    const normalizedRole = normalizeRole(u.role, u.email);
    const normalizedTier = normalizeTier(u.tier);
    await writeAuditLog(admin.id, 'user.create', u.id, {
      email: u.email,
      role: normalizedRole,
      tier: normalizedTier,
    });

    return NextResponse.json(
      {
        user: {
          id: u.id,
          email: u.email,
          name: u.name,
          role: normalizedRole,
          tier: normalizedTier,
          noteCount: 0,
          createdAt: new Date(u.created_at).getTime(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    if (err && typeof err === 'object' && (err as { code?: string }).code === '23505') {
      return apiError(new HttpError(409, 'An account with this email already exists.'));
    }
    return apiError(err);
  }
}
