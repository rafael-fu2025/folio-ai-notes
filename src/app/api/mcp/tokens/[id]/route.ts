import { NextResponse } from 'next/server';
import { apiError, assertSameOrigin, HttpError } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    assertSameOrigin(req);
    const user = await requireUser();
    if (user.isDefaultLocal) {
      throw new HttpError(400, 'Sign in to an account to manage MCP tokens.');
    }
    const { id } = await context.params;
    if (!UUID_RE.test(id)) {
      throw new HttpError(400, 'Invalid token ID.');
    }

    await ensureDatabaseReady();
    // Strictly scoped to user_id = $2 so no user can revoke another user's token.
    const res = await getPool().query<{ id: string }>(
      `UPDATE user_api_tokens
       SET revoked_at = now()
       WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
       RETURNING id`,
      [id, user.id]
    );
    if (res.rowCount === 0) {
      throw new HttpError(404, 'Token not found.');
    }
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    return apiError(err);
  }
}
