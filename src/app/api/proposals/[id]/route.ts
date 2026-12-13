import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export async function PATCH(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    const { status } = (await req.json()) as { status?: 'approved' | 'dismissed' };
    if (status !== 'approved' && status !== 'dismissed') {
      return NextResponse.json({ error: 'Invalid proposal status.' }, { status: 400 });
    }
    await getPool().query(
      `UPDATE action_proposals SET status = $1 WHERE id = $2 AND user_id = $3`,
      [status, context.params.id, userId]
    );
    return NextResponse.json({ ok: true, status });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update proposal';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
