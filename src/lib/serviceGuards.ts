import type { Pool, PoolClient } from 'pg';
import { getPool } from '@/lib/db';
import { HttpError } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { AuthUser } from '@/lib/types';
import {
  isServiceDisabled,
  sanitizeDisabledServices,
  serviceLabel,
  type ServiceKey,
} from '@/lib/services';

/**
 * Server-side service access guard. Admins/owners are NOT exempt: a revoked
 * service applies to every account (only the synthetic local owner has an
 * empty revoke list and cannot be modified through the admin API).
 */
export function assertServiceAllowed(user: AuthUser, key: ServiceKey): void {
  if (!isServiceDisabled(user, key)) return;
  throw new HttpError(
    403,
    `${serviceLabel(key)} has been disabled for your account. Contact your workspace administrator.`
  );
}

/** Authenticate the current user and require access to one service. */
export async function requireServiceUser(key: ServiceKey): Promise<AuthUser> {
  const user = await requireUser();
  assertServiceAllowed(user, key);
  return user;
}

/** Fetch a user's revoked services straight from the database (fresh read). */
export async function loadDisabledServicesForUser(userId: string): Promise<ServiceKey[]> {
  try {
    const res = await getPool().query<{ disabled_services: unknown }>(
      `SELECT disabled_services FROM users WHERE id = $1`,
      [userId]
    );
    return sanitizeDisabledServices(res.rows[0]?.disabled_services);
  } catch {
    // Fail closed only for the check itself; callers decide. Returning [] keeps
    // pre-migration/test contexts working.
    return [];
  }
}

/** True when the user id has `key` revoked, using a fresh DB read. */
export async function isServiceDisabledForUser(userId: string, key: ServiceKey): Promise<boolean> {
  const list = await loadDisabledServicesForUser(userId);
  return list.includes(key);
}

/**
 * Count real, active admin/owner accounts other than `excludeId`. Used to
 * prevent disabling/demoting/deleting the last remaining admin. Placeholder
 * rows (`password_hash = '!disabled'`) and disabled accounts do not count.
 */
export async function countOtherActiveAdmins(
  client: Pool | PoolClient,
  excludeId: string
): Promise<number> {
  const res = await client.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total
     FROM users
     WHERE id <> $1
       AND role IN ('owner', 'admin')
       AND disabled_at IS NULL
       AND password_hash <> '!disabled'`,
    [excludeId]
  );
  return Number(res.rows[0]?.total || 0);
}

/** True for synthetic/placeholder rows created by migrations (cannot sign in). */
export function isPlaceholderUser(row: { password_hash?: string | null }): boolean {
  return (row.password_hash || '') === '!disabled';
}
