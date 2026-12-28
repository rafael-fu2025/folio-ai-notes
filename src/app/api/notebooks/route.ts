import { NextResponse } from 'next/server';
import { withTransaction, ensureDatabaseReady, getPool } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { assertNotebookCapacity } from '@/lib/tierGuards';
import { apiError, assertSameOrigin, readJson, ValidationError } from '@/lib/api';
import { notebookCreateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const user = await requireUser();
    await ensureDatabaseReady();
    const res = await getPool().query<{ id: string; name: string; created_at: Date }>(
      `SELECT id, name, created_at FROM notebooks WHERE user_id = $1 ORDER BY created_at ASC`,
      [user.id]
    );
    return NextResponse.json({
      notebooks: res.rows.map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: new Date(row.created_at).getTime(),
      })),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const userId = user.id;
    assertSameOrigin(req);
    const { name } = await readJson(req, notebookCreateSchema);
    const clean = name.trim();
    if (!clean) {
      throw new ValidationError('Notebook name is required.');
    }
    if (clean.toLowerCase() === 'unfiled') {
      throw new ValidationError('"Unfiled" is reserved and cannot be used as a notebook name.');
    }

    const result = await withTransaction(async (client) => {
      const existing = await client.query<{ id: string; name: string; created_at: Date }>(
        `SELECT id, name, created_at
         FROM notebooks
         WHERE user_id = $1 AND lower(name) = lower($2)
         ORDER BY created_at ASC
         LIMIT 1`,
        [userId, clean]
      );
      if (existing.rows[0]) {
        return { row: existing.rows[0], created: false };
      }

      await assertNotebookCapacity(client, user);
      const res = await client.query<{ id: string; name: string; created_at: Date }>(
        `INSERT INTO notebooks (user_id, name)
         VALUES ($1, $2)
         ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id, name, created_at`,
        [userId, clean]
      );
      return { row: res.rows[0], created: true };
    });

    if (result.created) {
      publishWorkspaceEvent(userId, {
        resource: 'notebook',
        id: result.row.id,
        clientId: req.headers.get('x-folio-client-id'),
      });
    }
    return NextResponse.json(
      {
        id: result.row.id,
        name: result.row.name,
        createdAt: new Date(result.row.created_at).getTime(),
      },
      { status: result.created ? 201 : 200 }
    );
  } catch (err) {
    return apiError(err);
  }
}
