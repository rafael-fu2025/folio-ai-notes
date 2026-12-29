import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, NotFoundError, ValidationError } from '@/lib/api';
import { requireAdminUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const patchFeedbackSchema = z
  .object({
    status: z.enum(['new', 'planned', 'in_progress', 'done', 'dismissed']).optional(),
    adminNote: z.string().trim().max(1000).optional(),
  })
  .refine((d) => d.status !== undefined || d.adminNote !== undefined, {
    message: 'Nothing to update.',
  });

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireAdminUser();
    const { id } = await context.params;
    if (!UUID_RE.test(id)) throw new ValidationError('Invalid feedback id.');

    const body = await req.json().catch(() => null);
    const parsed = patchFeedbackSchema.parse(body);

    await ensureDatabaseReady();

    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [];
    if (parsed.status !== undefined) {
      params.push(parsed.status);
      sets.push(`status = $${params.length}`);
    }
    if (parsed.adminNote !== undefined) {
      params.push(parsed.adminNote);
      sets.push(`admin_note = $${params.length}`);
    }
    params.push(id);

    const updated = await getPool().query<{
      id: string;
      status: string;
      admin_note: string;
      updated_at: string;
    }>(
      `UPDATE user_feedback
       SET ${sets.join(', ')}
       WHERE id = $${params.length}
       RETURNING id, status, admin_note, updated_at`,
      params
    );

    if (updated.rows.length === 0) {
      throw new NotFoundError('Feedback entry not found.');
    }

    const row = updated.rows[0];
    return NextResponse.json({
      ok: true,
      id: row.id,
      status: row.status,
      adminNote: row.admin_note,
      updatedAt: new Date(row.updated_at).getTime(),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireAdminUser();
    const { id } = await context.params;
    if (!UUID_RE.test(id)) throw new ValidationError('Invalid feedback id.');

    await ensureDatabaseReady();
    const res = await getPool().query(`DELETE FROM user_feedback WHERE id = $1 RETURNING id`, [id]);
    if (res.rows.length === 0) {
      throw new NotFoundError('Feedback entry not found.');
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
