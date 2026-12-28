import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { normalizeRole, requireAdminUser } from '@/lib/auth';
import { normalizeTier } from '@/lib/tiers';
import {
  assertSameOrigin,
  apiError,
  HttpError,
  NotFoundError,
  parseUuidParam,
  readJson,
} from '@/lib/api';

const adminUpdateUserSchema = z
  .object({
    role: z.enum(['admin', 'member']).optional(),
    tier: z.enum(['personal', 'pro', 'team']).optional(),
    name: z.string().trim().min(1).max(100).optional(),
  })
  .refine((value) => value.role !== undefined || value.tier !== undefined || value.name !== undefined, {
    message: 'At least one field is required.',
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
      '[admin/users/:id] Failed to write audit log:',
      err instanceof Error ? err.message : err
    );
  }
}

export async function PATCH(req: Request, context: { params: { id: string } }) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    const targetId = parseUuidParam(context.params.id);
    const body = await readJson(req, adminUpdateUserSchema);

    await ensureDatabaseReady();
    const pool = getPool();

    const found = await pool.query<{
      id: string;
      email: string;
      name: string;
      role: string;
      tier: string;
    }>(`SELECT id, email, name, role, tier FROM users WHERE id = $1`, [targetId]);
    const target = found.rows[0];
    if (!target) {
      throw new NotFoundError('User not found.');
    }

    const currentRole = normalizeRole(target.role, target.email);
    if (currentRole === 'owner') {
      throw new HttpError(400, 'Owner account cannot be modified.');
    }
    if (target.id === admin.id && body.role !== undefined && body.role !== 'admin') {
      throw new HttpError(400, 'You cannot demote your own admin account.');
    }

    const nextRole = body.role ?? normalizeRole(target.role, target.email);
    const nextName = body.name !== undefined ? body.name : target.name;
    const nextTier = body.tier !== undefined ? body.tier : normalizeTier(target.tier);

    const updated = await pool.query<{
      id: string;
      email: string;
      name: string;
      role: string;
      tier: string;
    }>(
      `UPDATE users SET role = $1, name = $2, tier = $3
       WHERE id = $4
       RETURNING id, email, name, role, tier`,
      [nextRole, nextName, nextTier, targetId]
    );

    const u = updated.rows[0];
    const normalizedRole = normalizeRole(u.role, u.email);
    const normalizedTier = normalizeTier(u.tier);
    await writeAuditLog(admin.id, 'user.update', targetId, {
      changes: body,
    });

    return NextResponse.json({
      user: {
        id: u.id,
        email: u.email,
        name: u.name,
        role: normalizedRole,
        tier: normalizedTier,
      },
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(req: Request, context: { params: { id: string } }) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    const targetId = parseUuidParam(context.params.id);

    if (targetId === admin.id) {
      throw new HttpError(400, 'You cannot delete your own account.');
    }

    await ensureDatabaseReady();
    const pool = getPool();
    const found = await pool.query<{ id: string; email: string; role: string }>(
      `SELECT id, email, role FROM users WHERE id = $1`,
      [targetId]
    );
    const target = found.rows[0];
    if (!target) {
      throw new NotFoundError('User not found.');
    }
    if (normalizeRole(target.role, target.email) === 'owner') {
      throw new HttpError(400, 'The workspace owner account cannot be deleted.');
    }

    await withTransaction(async (client) => {
      await client.query(`DELETE FROM action_proposals WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM ai_recipes WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM ai_settings WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM calendar_events WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM attachments WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM audio_recordings WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM transcript_segments WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM note_snapshots WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM tasks WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM note_links WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM note_chunks WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM note_trash WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM note_audio_overviews WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM notes WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM notebooks WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM flashcards WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM ai_chat_messages WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM ai_chat_sessions WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM chat_attachments WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM whiteboard_boards WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM users WHERE id = $1`, [targetId]);
    });

    await writeAuditLog(admin.id, 'user.delete', targetId, {
      email: target.email,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
