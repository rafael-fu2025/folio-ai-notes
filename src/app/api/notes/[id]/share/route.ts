import { NextResponse } from 'next/server';
import {
  apiError,
  assertSameOrigin,
  parseUuidParam,
  requireContentLength,
  ValidationError,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getOwnedNote } from '@/lib/ownership';
import { createOrReuseShareLink } from '@/lib/noteShare';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { shareCreateSchema } from '@/lib/validation';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

interface ShareBody {
  rotate?: boolean;
  expiresInDays?: number | null;
}

async function readOptionalShareBody(req: Request): Promise<ShareBody> {
  requireContentLength(req, 16 * 1024);
  const text = await req.text();
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ValidationError('Request body must be valid JSON.');
  }
  const result = shareCreateSchema.safeParse(parsed ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new ValidationError(issue ? issue.message : 'Invalid request.');
  }
  return result.data ?? {};
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireServiceUser('sharing');
    assertSameOrigin(req);
    const noteId = parseUuidParam((await context.params).id, 'id');

    const body = await readOptionalShareBody(req);
    await ensureDatabaseReady();
    const pool = getPool();
    const note = await getOwnedNote(pool, user.id, noteId);

    const link = await createOrReuseShareLink({
      user,
      note: {
        id: noteId,
        is_private: note.is_private,
        share_token: note.share_token,
        share_expires_at: note.share_expires_at,
      },
      rotate: body.rotate,
      expiresInDays: body.expiresInDays,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({
      shareToken: link.shareToken,
      sharePath: link.sharePath,
      expiresAt: link.expiresAt ? link.expiresAt.toISOString() : null,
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
    assertSameOrigin(req);
    const noteId = parseUuidParam((await context.params).id, 'id');

    await ensureDatabaseReady();
    const pool = getPool();
    await getOwnedNote(pool, user.id, noteId);

    await pool.query(
      `UPDATE notes SET share_token = NULL, share_expires_at = NULL
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [noteId, user.id]
    );

    publishWorkspaceEvent(user.id, {
      resource: 'note',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
