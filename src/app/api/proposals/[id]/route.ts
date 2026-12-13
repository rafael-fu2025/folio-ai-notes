import { NextResponse } from 'next/server';
import { DEFAULT_USER_ID, ensureDatabaseReady, getPool } from '@/lib/db';

export async function PATCH(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    await ensureDatabaseReady();
    const { status } = (await req.json()) as { status?: 'approved' | 'dismissed' };
    if (status !== 'approved' && status !== 'dismissed') {
      return NextResponse.json({ error: 'Invalid proposal status.' }, { status: 400 });
    }
    await getPool().query(
      `UPDATE action_proposals SET status = $1 WHERE id = $2 AND user_id = $3`,
      [status, context.params.id, DEFAULT_USER_ID]
    );
    return NextResponse.json({ ok: true, status });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update proposal';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
