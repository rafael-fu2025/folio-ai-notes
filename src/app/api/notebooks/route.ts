import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { assertNotebookCapacity } from '@/lib/tierGuards';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import { notebookCreateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const userId = user.id;
    assertSameOrigin(req);
    const { name } = await readJson(req, notebookCreateSchema);
    const clean = name.trim();

    const row = await withTransaction(async (client) => {
      await assertNotebookCapacity(client, user);
      const res = await client.query<{ id: string; name: string; created_at: Date }>(
        `INSERT INTO notebooks (user_id, name)
         VALUES ($1, $2)
         ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id, name, created_at`,
        [userId, clean]
      );
      return res.rows[0];
    });

    publishWorkspaceEvent(userId, {
      resource: 'notebook',
      id: row.id,
      clientId: req.headers.get('x-folio-client-id'),
    });
    return NextResponse.json({
      id: row.id,
      name: row.name,
      createdAt: new Date(row.created_at).getTime(),
    });
  } catch (err) {
    return apiError(err);
  }
}
