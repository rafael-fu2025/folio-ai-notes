import type { Pool, PoolClient } from 'pg';
import { getPool } from '@/lib/db';

type Queryable = Pool | PoolClient;

/**
 * Best-effort audit log write. Failures are logged and never fail the caller's
 * request (consistent with the existing inline helpers in the admin routes).
 */
export async function writeAuditLog(
  actorId: string | null,
  action: string,
  targetType: string,
  targetId: string,
  metadata: Record<string, unknown>,
  db: Queryable = getPool()
): Promise<void> {
  try {
    await db.query(
      `INSERT INTO audit_logs (actor_user_id, action, target_type, target_id, metadata)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [actorId, action, targetType, targetId, JSON.stringify(metadata)]
    );
  } catch (err) {
    console.warn(
      `[audit] Failed to write audit log (${action}):`,
      err instanceof Error ? err.message : err
    );
  }
}
