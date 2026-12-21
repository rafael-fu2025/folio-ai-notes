import type { PoolClient } from 'pg';
import { HttpError } from '@/lib/api';
import { normalizeRole } from '@/lib/auth';
import { WORKSPACE_TIERS, normalizeTier, type TierSpec } from '@/lib/tiers';
import type { AuthUser } from '@/lib/types';

function isAdminLike(role: string | null | undefined, email?: string | null): boolean {
  const normalized = normalizeRole(role, email);
  return normalized === 'owner' || normalized === 'admin';
}

function isExemptUser(user: AuthUser): boolean {
  if (user.isAdmin) return true;
  if (user.isDefaultLocal) return true;
  return isAdminLike(user.role, user.email);
}

async function lockTierScope(client: PoolClient, scope: string, userId: string): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${scope}:${userId}`]);
}

async function enforceNoteCapacity(
  client: PoolClient,
  userId: string,
  spec: TierSpec
): Promise<void> {
  if (spec.maxNotes === null) return;
  await lockTierScope(client, 'folio_tier_notes', userId);
  const res = await client.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM notes WHERE user_id = $1 AND is_archived = false`,
    [userId]
  );
  if (Number(res.rows[0]?.total || 0) >= spec.maxNotes) {
    throw new HttpError(
      403,
      `Your ${spec.label} plan allows up to ${spec.maxNotes} active notes. Ask your admin to upgrade your workspace tier.`
    );
  }
}

async function enforceNotebookCapacity(
  client: PoolClient,
  userId: string,
  spec: TierSpec
): Promise<void> {
  if (spec.maxNotebooks === null) return;
  await lockTierScope(client, 'folio_tier_notebooks', userId);
  const res = await client.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM notebooks WHERE user_id = $1`,
    [userId]
  );
  if (Number(res.rows[0]?.total || 0) >= spec.maxNotebooks) {
    throw new HttpError(
      403,
      `Your ${spec.label} plan allows up to ${spec.maxNotebooks} notebooks. Ask your admin to upgrade your workspace tier.`
    );
  }
}

/**
 * Guard note creation against the workspace tier's active note limit.
 * Admins/owners are exempt. Must be called inside the creating transaction so
 * the advisory lock serializes concurrent inserts for the same user.
 */
export async function assertNoteCapacity(client: PoolClient, user: AuthUser): Promise<void> {
  if (isExemptUser(user)) return;
  const spec = WORKSPACE_TIERS[normalizeTier(user.tier)];
  await enforceNoteCapacity(client, user.id, spec);
}

/**
 * Guard notebook creation against the workspace tier's notebook limit.
 * Admins/owners are exempt.
 */
export async function assertNotebookCapacity(client: PoolClient, user: AuthUser): Promise<void> {
  if (isExemptUser(user)) return;
  const spec = WORKSPACE_TIERS[normalizeTier(user.tier)];
  await enforceNotebookCapacity(client, user.id, spec);
}

/**
 * Same notebook guard when only a user id is available (e.g. implicit notebook
 * creation from resolveNotebookIdByName). Missing placeholder users are skipped.
 */
export async function assertNotebookCapacityByUserId(
  client: PoolClient,
  userId: string
): Promise<void> {
  const res = await client.query<{ role: string | null; tier: string | null; email: string | null }>(
    `SELECT role, tier, email FROM users WHERE id = $1`,
    [userId]
  );
  const row = res.rows[0];
  if (!row) return;
  if (isAdminLike(row.role, row.email)) return;
  const spec = WORKSPACE_TIERS[normalizeTier(row.tier)];
  await enforceNotebookCapacity(client, userId, spec);
}
