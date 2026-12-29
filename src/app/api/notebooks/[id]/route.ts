import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import {
  apiError,
  assertSameOrigin,
  HttpError,
  NotFoundError,
  parseUuidParam,
  readJson,
  ValidationError,
} from '@/lib/api';
import { notebookCreateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const userId = user.id;
    assertSameOrigin(req);
    const notebookId = parseUuidParam((await context.params).id);
    const { name } = await readJson(req, notebookCreateSchema);
    const clean = name.trim();
    if (!clean) {
      throw new ValidationError('Notebook name is required.');
    }
    if (clean.toLowerCase() === 'unfiled') {
      throw new ValidationError('"Unfiled" is reserved and cannot be used as a notebook name.');
    }

    const updated = await withTransaction(async (client) => {
      const existing = await client.query<{ id: string; name: string; created_at: Date }>(
        `SELECT id, name, created_at FROM notebooks WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [notebookId, userId]
      );
      if (!existing.rows[0]) {
        throw new NotFoundError('Notebook not found.');
      }

      const conflict = await client.query<{ id: string }>(
        `SELECT id
         FROM notebooks
         WHERE user_id = $1 AND lower(name) = lower($2) AND id <> $3
         LIMIT 1`,
        [userId, clean, notebookId]
      );
      if (conflict.rows[0]) {
        throw new HttpError(409, 'A notebook with that name already exists.');
      }

      const res = await client.query<{ id: string; name: string; created_at: Date }>(
        `UPDATE notebooks SET name = $1 WHERE id = $2 AND user_id = $3 RETURNING id, name, created_at`,
        [clean, notebookId, userId]
      );
      return res.rows[0];
    });

    publishWorkspaceEvent(userId, {
      resource: 'notebook',
      id: notebookId,
      clientId: req.headers.get('x-folio-client-id'),
    });
    return NextResponse.json({
      id: updated.id,
      name: updated.name,
      createdAt: new Date(updated.created_at).getTime(),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const userId = user.id;
    assertSameOrigin(req);
    const notebookId = parseUuidParam((await context.params).id);

    await withTransaction(async (client) => {
      const res = await client.query<{ id: string }>(
        `DELETE FROM notebooks WHERE id = $1 AND user_id = $2 RETURNING id`,
        [notebookId, userId]
      );
      if (!res.rows[0]) {
        throw new NotFoundError('Notebook not found.');
      }
    });

    publishWorkspaceEvent(userId, {
      resource: 'notebook',
      id: notebookId,
      clientId: req.headers.get('x-folio-client-id'),
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
