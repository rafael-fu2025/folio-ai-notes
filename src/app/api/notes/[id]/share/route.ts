import crypto from 'crypto';
import { NextResponse } from 'next/server';
import {
  HttpError,
  ValidationError,
  apiError,
  assertSameOrigin,
  parseUuidParam,
  requireContentLength,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getOwnedNote } from '@/lib/ownership';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { WORKSPACE_TIERS, normalizeTier } from '@/lib/tiers';
import { shareCreateSchema } from '@/lib/validation';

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
  context: { params: { id: string } }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam(context.params.id, 'id');

    const tierSpec = WORKSPACE_TIERS[normalizeTier(user.tier)];
    if (!user.isAdmin && !tierSpec.allowTeamSharing) {
      throw new HttpError(403, 'Sharing is not available on your plan.');
    }

    const body = await readOptionalShareBody(req);
    await ensureDatabaseReady();
    const pool = getPool();
    const note = await getOwnedNote(pool, user.id, noteId);

    if (note.is_private) {
      throw new HttpError(400, 'Unlock this privacy-locked note before sharing.');
    }

    const existingToken = note.share_token;
    const shouldRotate = Boolean(body.rotate) || !existingToken;
    const token = shouldRotate
      ? crypto.randomBytes(12).toString('base64url')
      : (existingToken as string);

    let expiresAt: Date | null;
    if (body.expiresInDays === null) {
      expiresAt = null;
    } else if (typeof body.expiresInDays === 'number') {
      expiresAt = new Date(Date.now() + body.expiresInDays * 86_400_000);
    } else if (!shouldRotate && note.share_expires_at) {
      const existing = new Date(note.share_expires_at);
      expiresAt = Number.isNaN(existing.getTime()) ? null : existing;
    } else {
      expiresAt = null;
    }

    await pool.query(
      `UPDATE notes SET share_token = $1, share_expires_at = $2 WHERE id = $3 AND user_id = $4`,
      [token, expiresAt ? expiresAt.toISOString() : null, noteId, user.id]
    );

    publishWorkspaceEvent(user.id, {
      resource: 'note',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({
      shareToken: token,
      sharePath: `/share/${token}`,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam(context.params.id, 'id');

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
