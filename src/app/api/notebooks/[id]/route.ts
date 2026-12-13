import { NextResponse } from 'next/server';
import { DEFAULT_USER_ID, ensureDatabaseReady, getPool } from '@/lib/db';

export async function DELETE(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    await ensureDatabaseReady();
    await getPool().query(`DELETE FROM notebooks WHERE id = $1 AND user_id = $2`, [
      context.params.id,
      DEFAULT_USER_ID,
    ]);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to delete notebook';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
