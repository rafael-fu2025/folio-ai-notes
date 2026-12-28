import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { normalizeRole, requireAdminUser, revokeUserSessions } from '@/lib/auth';
import { normalizeTier } from '@/lib/tiers';
import { SERVICE_KEYS, sanitizeDisabledServices } from '@/lib/services';
import { countOtherActiveAdmins, isPlaceholderUser } from '@/lib/serviceGuards';
import { writeAuditLog } from '@/lib/auditLog';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';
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
    disabled: z.boolean().optional(),
    disabledReason: z.string().trim().max(300).optional(),
    disabledServices: z.array(z.enum(SERVICE_KEYS)).max(SERVICE_KEYS.length).optional(),
  })
  .refine(
    (value) =>
      value.role !== undefined ||
      value.tier !== undefined ||
      value.name !== undefined ||
      value.disabled !== undefined ||
      value.disabledReason !== undefined ||
      value.disabledServices !== undefined,
    { message: 'At least one field is required.' }
  );

interface TargetRow {
  id: string;
  email: string;
  name: string;
  role: string;
  tier: string;
  password_hash: string;
  disabled_at: Date | null;
  disabled_reason: string;
  disabled_services: unknown;
}

const TARGET_COLUMNS = `id, email, name, role, tier, password_hash, disabled_at, disabled_reason, disabled_services`;

export async function PATCH(req: Request, context: { params: { id: string } }) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    await enforceRateLimitKeyAsync(`admin:users:mutate:${admin.id}`, {
      max: 60,
      windowMs: 60_000,
    });
    const targetId = parseUuidParam(context.params.id);
    const body = await readJson(req, adminUpdateUserSchema);

    await ensureDatabaseReady();
    const pool = getPool();

    const found = await pool.query<TargetRow>(
      `SELECT ${TARGET_COLUMNS} FROM users WHERE id = $1`,
      [targetId]
    );
    const target = found.rows[0];
    if (!target) {
      throw new NotFoundError('User not found.');
    }
    if (isPlaceholderUser(target)) {
      throw new HttpError(400, 'System accounts cannot be modified.');
    }

    const currentRole = normalizeRole(target.role, target.email);
    if (currentRole === 'owner') {
      throw new HttpError(400, 'Owner account cannot be modified.');
    }
    const isSelf = target.id === admin.id;
    if (isSelf && body.role !== undefined && body.role !== 'admin') {
      throw new HttpError(400, 'You cannot demote your own admin account.');
    }
    if (isSelf && body.disabled === true) {
      throw new HttpError(400, 'You cannot disable your own account.');
    }

    const wasAdmin = currentRole === 'admin';
    const wasDisabled = Boolean(target.disabled_at);
    const willDisable = body.disabled === true ? true : body.disabled === false ? false : wasDisabled;
    if (willDisable && !wasDisabled && wasAdmin && !isSelf) {
      const others = await countOtherActiveAdmins(pool, target.id);
      if (others === 0) {
        throw new HttpError(400, 'At least one active admin account must remain.');
      }
    }
    if (body.role === 'member' && wasAdmin && !isSelf) {
      const others = await countOtherActiveAdmins(pool, target.id);
      if (others === 0) {
        throw new HttpError(400, 'At least one active admin account must remain.');
      }
    }

    const nextRole = body.role ?? currentRole;
    const nextName = body.name !== undefined ? body.name : target.name;
    const nextTier = body.tier !== undefined ? body.tier : normalizeTier(target.tier);
    const nextDisabledAt =
      body.disabled === true
        ? target.disabled_at ?? new Date()
        : body.disabled === false
        ? null
        : target.disabled_at;
    const nextDisabledBy =
      body.disabled === true ? admin.id : body.disabled === false ? null : null;
    const nextDisabledReason =
      body.disabled === false
        ? ''
        : body.disabledReason !== undefined
        ? body.disabledReason
        : body.disabled === true
        ? target.disabled_reason || ''
        : target.disabled_reason || '';
    const nextDisabledServices =
      body.disabledServices !== undefined
        ? sanitizeDisabledServices(body.disabledServices)
        : sanitizeDisabledServices(target.disabled_services);

    const updated = await withTransaction(async (client) => {
      const res = await client.query<TargetRow>(
        `UPDATE users
         SET role = $1, name = $2, tier = $3,
             disabled_at = $4,
             disabled_by = CASE WHEN $5::uuid IS NULL THEN disabled_by ELSE $5::uuid END,
             disabled_reason = $6,
             disabled_services = $7::text[]
         WHERE id = $8
         RETURNING ${TARGET_COLUMNS}`,
        [
          nextRole,
          nextName,
          nextTier,
          nextDisabledAt ? nextDisabledAt.toISOString() : null,
          nextDisabledBy,
          nextDisabledReason,
          nextDisabledServices,
          targetId,
        ]
      );
      return res.rows[0];
    });

    // Disabling an account ends every active session immediately.
    let sessionsRevoked = 0;
    if (body.disabled === true && !wasDisabled) {
      sessionsRevoked = await revokeUserSessions(targetId);
    }
    if (body.disabled === false && wasDisabled) {
      await pool.query(`UPDATE users SET disabled_by = NULL WHERE id = $1`, [targetId]);
    }
    if (body.disabled === false) {
      await pool.query(`UPDATE users SET disabled_at = NULL, disabled_by = NULL, disabled_reason = '' WHERE id = $1`, [targetId]);
    }

    const u = updated;
    const normalizedRole = normalizeRole(u.role, u.email);
    const normalizedTier = normalizeTier(u.tier);

    if (body.disabled === true && !wasDisabled) {
      await writeAuditLog(admin.id, 'user.disable', 'user', targetId, {
        email: target.email,
        reason: nextDisabledReason || undefined,
        sessionsRevoked,
      });
    } else if (body.disabled === false && wasDisabled) {
      await writeAuditLog(admin.id, 'user.enable', 'user', targetId, { email: target.email });
    }
    if (body.disabledServices !== undefined) {
      await writeAuditLog(admin.id, 'user.services', 'user', targetId, {
        email: target.email,
        disabledServices: nextDisabledServices,
      });
    }
    const otherChanges: Record<string, unknown> = {};
    if (body.role !== undefined && body.role !== currentRole) {
      otherChanges.role = { from: currentRole, to: nextRole };
    }
    if (body.tier !== undefined && body.tier !== nextTier) {
      otherChanges.tier = { from: normalizeTier(target.tier), to: nextTier };
    }
    if (body.name !== undefined && body.name !== target.name) {
      otherChanges.name = { from: target.name, to: nextName };
    }
    if (Object.keys(otherChanges).length > 0) {
      await writeAuditLog(admin.id, 'user.update', 'user', targetId, {
        email: target.email,
        changes: otherChanges,
      });
    }

    return NextResponse.json({
      user: {
        id: u.id,
        email: u.email,
        name: u.name,
        role: normalizedRole,
        tier: normalizedTier,
        status: u.disabled_at ? 'disabled' : 'active',
        disabledAt: u.disabled_at ? new Date(u.disabled_at).getTime() : null,
        disabledReason: nextDisabledReason,
        disabledServices: nextDisabledServices,
      },
      ...(sessionsRevoked > 0 ? { sessionsRevoked } : {}),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(req: Request, context: { params: { id: string } }) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    await enforceRateLimitKeyAsync(`admin:users:mutate:${admin.id}`, {
      max: 60,
      windowMs: 60_000,
    });
    const targetId = parseUuidParam(context.params.id);

    if (targetId === admin.id) {
      throw new HttpError(400, 'You cannot delete your own account.');
    }

    await ensureDatabaseReady();
    const pool = getPool();
    const found = await pool.query<{
      id: string;
      email: string;
      role: string;
      password_hash: string;
      disabled_at: Date | null;
    }>(`SELECT id, email, role, password_hash, disabled_at FROM users WHERE id = $1`, [targetId]);
    const target = found.rows[0];
    if (!target) {
      throw new NotFoundError('User not found.');
    }
    if (isPlaceholderUser(target)) {
      throw new HttpError(400, 'System accounts cannot be deleted.');
    }
    const currentRole = normalizeRole(target.role, target.email);
    if (currentRole === 'owner') {
      throw new HttpError(400, 'The workspace owner account cannot be deleted.');
    }
    if (currentRole === 'admin' && !target.disabled_at) {
      const others = await countOtherActiveAdmins(pool, targetId);
      if (others === 0) {
        throw new HttpError(400, 'At least one active admin account must remain.');
      }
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

    await writeAuditLog(admin.id, 'user.delete', 'user', targetId, {
      email: target.email,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
