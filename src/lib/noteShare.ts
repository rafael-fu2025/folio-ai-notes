import crypto from 'crypto';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { HttpError } from '@/lib/api';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { WORKSPACE_TIERS, normalizeTier } from '@/lib/tiers';
import { isServiceDisabled } from '@/lib/services';
import type { AuthUser } from '@/lib/types';

export interface ShareLinkResult {
  shareToken: string;
  sharePath: string;
  expiresAt: Date | null;
}

/** The subset of a note row needed to create/reuse a share link. */
export interface ShareableNote {
  id: string;
  is_private: boolean;
  share_token: string | null;
  share_expires_at: Date | string | null;
}

/**
 * Create (or reuse) a public share link for a note the user owns.
 * Shared by the share-link route and the "email this note" route so both obey
 * the same tier, privacy, token and expiry rules.
 */
export async function createOrReuseShareLink(opts: {
  user: AuthUser;
  note: ShareableNote;
  rotate?: boolean;
  expiresInDays?: number | null;
  clientId?: string | null;
}): Promise<ShareLinkResult> {
  const { user, note } = opts;

  if (isServiceDisabled(user, 'sharing')) {
    throw new HttpError(
      403,
      'Sharing has been disabled for your account. Contact your workspace administrator.'
    );
  }
  const tierSpec = WORKSPACE_TIERS[normalizeTier(user.tier)];
  if (!user.isAdmin && !tierSpec.allowTeamSharing) {
    throw new HttpError(403, 'Sharing is not available on your plan.');
  }
  if (note.is_private) {
    throw new HttpError(400, 'Unlock this privacy-locked note before sharing.');
  }

  const existingToken = note.share_token;
  const shouldRotate = Boolean(opts.rotate) || !existingToken;
  const token = shouldRotate
    ? crypto.randomBytes(12).toString('base64url')
    : (existingToken as string);

  let expiresAt: Date | null;
  if (opts.expiresInDays === null) {
    expiresAt = null;
  } else if (typeof opts.expiresInDays === 'number') {
    expiresAt = new Date(Date.now() + opts.expiresInDays * 86_400_000);
  } else if (!shouldRotate && note.share_expires_at) {
    const existing = new Date(note.share_expires_at);
    expiresAt = Number.isNaN(existing.getTime()) ? null : existing;
  } else {
    expiresAt = null;
  }

  await ensureDatabaseReady();
  const pool = getPool();
  await pool.query(
    `UPDATE notes SET share_token = $1, share_expires_at = $2 WHERE id = $3 AND user_id = $4`,
    [token, expiresAt ? expiresAt.toISOString() : null, note.id, user.id]
  );

  publishWorkspaceEvent(user.id, {
    resource: 'note',
    id: note.id,
    clientId: opts.clientId ?? null,
  });

  return {
    shareToken: token,
    sharePath: `/share/${token}`,
    expiresAt,
  };
}
