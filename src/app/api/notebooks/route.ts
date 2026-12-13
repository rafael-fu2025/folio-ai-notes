import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import { WORKSPACE_TIERS, normalizeTier } from '@/lib/tiers';
import { publishWorkspaceEvent } from '@/lib/realtime';

export async function POST(req: Request) {
  try {
    const user = await getCurrentUser();
    const userId = user.id;
    await ensureDatabaseReady();
    const tierSpec = WORKSPACE_TIERS[normalizeTier(user.tier)];
    if (!user.isAdmin && tierSpec.maxNotebooks !== null) {
      const cnt = await getPool().query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM notebooks WHERE user_id = $1`,
        [userId]
      );
      if (Number(cnt.rows[0]?.total || 0) >= tierSpec.maxNotebooks) {
        return NextResponse.json(
          { error: `Your ${tierSpec.label} plan allows up to ${tierSpec.maxNotebooks} notebooks. Ask your admin to upgrade your workspace tier.` },
          { status: 403 }
        );
      }
    }
    const { name } = (await req.json()) as { name?: string };
    const clean = (name || '').trim();
    if (!clean) {
      return NextResponse.json({ error: 'Notebook name is required.' }, { status: 400 });
    }
    const res = await getPool().query<{ id: string; name: string; created_at: Date }>(
      `INSERT INTO notebooks (user_id, name)
       VALUES ($1, $2)
       ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id, name, created_at`,
      [userId, clean]
    );
    const row = res.rows[0];
    publishWorkspaceEvent(userId, { resource: 'notebook', id: row.id, clientId: req.headers.get('x-folio-client-id') });
    return NextResponse.json({
      id: row.id,
      name: row.name,
      createdAt: new Date(row.created_at).getTime(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create notebook';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
