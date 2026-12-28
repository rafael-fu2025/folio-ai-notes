import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import { recipeCreateSchema } from '@/lib/validation';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import { publishWorkspaceEvent } from '@/lib/realtime';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const user = await requireUser();
    await ensureDatabaseReady();
    const res = await getPool().query<{ id: string; name: string; prompt: string }>(
      `SELECT id, name, prompt FROM ai_recipes WHERE user_id = $1 ORDER BY created_at ASC`,
      [user.id]
    );
    return NextResponse.json({ recipes: res.rows });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireUser();
    await enforceRateLimitAsync(req, 'recipes-create', { max: 60, windowMs: 60_000 });

    const body = await readJson(req, recipeCreateSchema, 100_000);
    await ensureDatabaseReady();

    const res = await getPool().query<{ id: string; name: string; prompt: string }>(
      `INSERT INTO ai_recipes (user_id, name, prompt)
       VALUES ($1, $2, $3)
       RETURNING id, name, prompt`,
      [user.id, body.name, body.prompt]
    );

    const created = res.rows[0];
    const clientId = req.headers.get('x-folio-client-id') || undefined;
    publishWorkspaceEvent(user.id, { resource: 'recipe', id: created?.id, clientId });

    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
