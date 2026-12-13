import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';

export async function DELETE(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    await getPool().query(`DELETE FROM notebooks WHERE id = $1 AND user_id = $2`, [
      context.params.id,
      userId,
    ]);
    publishWorkspaceEvent(userId, { resource: 'notebook', id: context.params.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to delete notebook';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
