import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { normalizeRole, requireAdminUser } from '@/lib/auth';
import { normalizeTier } from '@/lib/tiers';

export async function PATCH(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
    }

    await ensureDatabaseReady();
    const targetId = context.params.id;
    const body = (await req.json()) as { role?: 'admin' | 'member'; tier?: 'personal' | 'pro' | 'team'; name?: string };
    const pool = getPool();

    const found = await pool.query<{ id: string; email: string; name: string; role: string; tier: string }>(
      `SELECT id, email, name, role, tier FROM users WHERE id = $1`,
      [targetId]
    );
    const target = found.rows[0];
    if (!target) {
      return NextResponse.json({ error: 'User not found.' }, { status: 404 });
    }

    const currentRole = normalizeRole(target.role, target.email);
    if (body.role && currentRole === 'owner') {
      return NextResponse.json({ error: 'Owner role cannot be changed.' }, { status: 400 });
    }
    if (body.role && target.id === admin.id && body.role !== 'admin') {
      return NextResponse.json({ error: 'You cannot demote your own admin account.' }, { status: 400 });
    }

    const nextRole = body.role === 'admin' || body.role === 'member' ? body.role : target.role;
    const nextName = body.name?.trim() ? body.name.trim() : target.name;
    const nextTier = body.tier ? normalizeTier(body.tier) : normalizeTier(target.tier);

    const updated = await pool.query<{ id: string; email: string; name: string; role: string; tier: string }>(
      `UPDATE users SET role = $1, name = $2, tier = $3 WHERE id = $4 RETURNING id, email, name, role, tier`,
      [nextRole, nextName, nextTier, targetId]
    );

    const u = updated.rows[0];
    return NextResponse.json({
      user: {
        id: u.id,
        email: u.email,
        name: u.name,
        role: normalizeRole(u.role, u.email),
        tier: normalizeTier(u.tier),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update user';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
    }

    const targetId = context.params.id;
    if (targetId === admin.id) {
      return NextResponse.json({ error: 'You cannot delete your own account.' }, { status: 400 });
    }

    await ensureDatabaseReady();
    const pool = getPool();
    const found = await pool.query<{ id: string; email: string; role: string }>(
      `SELECT id, email, role FROM users WHERE id = $1`,
      [targetId]
    );
    const target = found.rows[0];
    if (!target) {
      return NextResponse.json({ error: 'User not found.' }, { status: 404 });
    }
    if (normalizeRole(target.role, target.email) === 'owner') {
      return NextResponse.json({ error: 'The workspace owner account cannot be deleted.' }, { status: 400 });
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
      await client.query(`DELETE FROM notes WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM notebooks WHERE user_id = $1`, [targetId]);
      await client.query(`DELETE FROM users WHERE id = $1`, [targetId]);
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to delete user';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
