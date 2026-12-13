import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export async function POST(req: Request) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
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
