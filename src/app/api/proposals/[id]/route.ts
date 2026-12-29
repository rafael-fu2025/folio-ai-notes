import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, NotFoundError, parseUuidParam, readJson } from '@/lib/api';
import { proposalUpdateSchema } from '@/lib/validation';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import { publishWorkspaceEvent } from '@/lib/realtime';

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    assertSameOrigin(req);
    const user = await requireUser();
    await enforceRateLimitAsync(req, 'proposals-update', { max: 120, windowMs: 60_000 });

    const { id } = await context.params;
    const proposalId = parseUuidParam(id, 'proposal id');
    const { status } = await readJson(req, proposalUpdateSchema, 10_000);
    await ensureDatabaseReady();

    const res = await getPool().query<{ id: string; status: string }>(
      `UPDATE action_proposals
       SET status = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, status`,
      [status, proposalId, user.id]
    );
    if (res.rows.length === 0) {
      throw new NotFoundError('Proposal not found.');
    }

    const clientId = req.headers.get('x-folio-client-id') || undefined;
    publishWorkspaceEvent(user.id, { resource: 'proposal', id: proposalId, clientId });

    return NextResponse.json({ ok: true, status: res.rows[0].status });
  } catch (err) {
    return apiError(err);
  }
}
