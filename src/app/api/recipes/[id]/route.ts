import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, NotFoundError, parseUuidParam } from '@/lib/api';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import { publishWorkspaceEvent } from '@/lib/realtime';

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    assertSameOrigin(req);
    const user = await requireUser();
    await enforceRateLimitAsync(req, 'recipes-delete', { max: 120, windowMs: 60_000 });

    const { id } = await context.params;
    const recipeId = parseUuidParam(id, 'recipe id');
    await ensureDatabaseReady();

    const res = await getPool().query<{ id: string }>(
      `DELETE FROM ai_recipes WHERE id = $1 AND user_id = $2 RETURNING id`,
      [recipeId, user.id]
    );
    if (res.rows.length === 0) {
      throw new NotFoundError('Recipe not found.');
    }

    const clientId = req.headers.get('x-folio-client-id') || undefined;
    publishWorkspaceEvent(user.id, { resource: 'recipe', id: recipeId, clientId });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
