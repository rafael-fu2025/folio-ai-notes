import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { requireAdminUser } from '@/lib/auth';
import { apiError, parseIntParam } from '@/lib/api';

export const dynamic = 'force-dynamic';

interface AuditRow {
  id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  actor_name: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at: Date;
}

/** GET /api/admin/audit — recent admin/agent audit log entries (newest first). */
export async function GET(req: Request) {
  try {
    await requireAdminUser();
    await ensureDatabaseReady();
    const { searchParams } = new URL(req.url);
    const limit = parseIntParam(searchParams.get('limit'), {
      name: 'limit',
      min: 1,
      max: 100,
      defaultValue: 50,
    });
    const offset = parseIntParam(searchParams.get('offset'), {
      name: 'offset',
      min: 0,
      max: 100_000,
      defaultValue: 0,
    });
    const actionPrefix = (searchParams.get('action') || '').trim().slice(0, 80);
    const params: unknown[] = [];
    let where = '';
    if (actionPrefix) {
      params.push(`${actionPrefix}%`);
      where = `WHERE a.action ILIKE $${params.length}`;
    }
    params.push(limit, offset);
    const limitIdx = params.length - 1;
    const offsetIdx = params.length;
    const res = await getPool().query<AuditRow>(
      `SELECT a.id, a.actor_user_id, u.email AS actor_email, u.name AS actor_name,
              a.action, a.target_type, a.target_id, a.metadata, a.created_at
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       ${where}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    );
    const countRes = actionPrefix
      ? await getPool().query<{ total: string }>(
          `SELECT COUNT(*)::text AS total FROM audit_logs WHERE action ILIKE $1`,
          [`${actionPrefix}%`]
        )
      : await getPool().query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM audit_logs`);
    return NextResponse.json({
      entries: res.rows.map((r) => ({
        id: r.id,
        actorId: r.actor_user_id,
        actorEmail: r.actor_email || '',
        actorName: r.actor_name || '',
        action: r.action,
        targetType: r.target_type || '',
        targetId: r.target_id || '',
        metadata: r.metadata || {},
        createdAt: new Date(r.created_at).getTime(),
      })),
      total: Number(countRes.rows[0]?.total || 0),
    });
  } catch (err) {
    return apiError(err);
  }
}
