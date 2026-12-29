import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api';
import { requireAdminUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';

export const dynamic = 'force-dynamic';

const VALID_KINDS = new Set(['feature', 'feedback', 'bug']);
const VALID_STATUSES = new Set(['new', 'planned', 'in_progress', 'done', 'dismissed']);

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, '!$&');
}

export async function GET(req: Request) {
  try {
    await requireAdminUser();
    await ensureDatabaseReady();

    const { searchParams } = new URL(req.url);
    const kindParam = (searchParams.get('kind') || 'all').trim().toLowerCase();
    const statusParam = (searchParams.get('status') || 'all').trim().toLowerCase();
    const searchQ = (searchParams.get('q') || '').trim().slice(0, 120);
    const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
    const page = Number.isFinite(rawPage) ? Math.min(10_000, Math.max(1, rawPage)) : 1;
    const rawPageSize = Number.parseInt(searchParams.get('pageSize') || '20', 10);
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(5, rawPageSize)) : 20;
    const offset = (page - 1) * pageSize;

    const pool = getPool();

    const whereClauses: string[] = [];
    const params: unknown[] = [];

    if (VALID_KINDS.has(kindParam)) {
      params.push(kindParam);
      whereClauses.push(`f.kind = $${params.length}`);
    }
    if (VALID_STATUSES.has(statusParam)) {
      params.push(statusParam);
      whereClauses.push(`f.status = $${params.length}`);
    }
    if (searchQ) {
      params.push(`%${escapeLike(searchQ)}%`);
      const p = `$${params.length}`;
      whereClauses.push(
        `(f.title ILIKE ${p} ESCAPE '!' OR f.message ILIKE ${p} ESCAPE '!' OR f.sender_name ILIKE ${p} ESCAPE '!' OR f.sender_email ILIKE ${p} ESCAPE '!' OR COALESCE(u.email, '') ILIKE ${p} ESCAPE '!')`
      );
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const [statsRes, countRes, rowsRes] = await Promise.all([
      pool.query<{
        total: string;
        new_count: string;
        feature_count: string;
        feedback_count: string;
        bug_count: string;
        done_count: string;
      }>(
        `SELECT
           COUNT(*)::text AS total,
           COUNT(*) FILTER (WHERE status = 'new')::text AS new_count,
           COUNT(*) FILTER (WHERE kind = 'feature')::text AS feature_count,
           COUNT(*) FILTER (WHERE kind = 'feedback')::text AS feedback_count,
           COUNT(*) FILTER (WHERE kind = 'bug')::text AS bug_count,
           COUNT(*) FILTER (WHERE status = 'done')::text AS done_count
         FROM user_feedback`
      ),
      pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM user_feedback f
         LEFT JOIN users u ON u.id = f.user_id
         ${whereSql}`,
        params
      ),
      pool.query<{
        id: string;
        kind: 'feature' | 'feedback' | 'bug';
        title: string;
        message: string;
        sender_name: string;
        sender_email: string;
        user_id: string | null;
        account_name: string | null;
        account_email: string | null;
        status: 'new' | 'planned' | 'in_progress' | 'done' | 'dismissed';
        admin_note: string;
        created_at: string;
        updated_at: string;
      }>(
        `SELECT
           f.id,
           f.kind,
           f.title,
           f.message,
           f.sender_name,
           f.sender_email,
           f.user_id,
           u.name AS account_name,
           u.email AS account_email,
           f.status,
           f.admin_note,
           f.created_at,
           f.updated_at
         FROM user_feedback f
         LEFT JOIN users u ON u.id = f.user_id
         ${whereSql}
         ORDER BY f.created_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, offset]
      ),
    ]);

    const s = statsRes.rows[0];
    const totalFiltered = Number(countRes.rows[0]?.total || 0);
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));

    return NextResponse.json(
      {
        stats: {
          total: Number(s?.total || 0),
          newCount: Number(s?.new_count || 0),
          featureCount: Number(s?.feature_count || 0),
          feedbackCount: Number(s?.feedback_count || 0),
          bugCount: Number(s?.bug_count || 0),
          doneCount: Number(s?.done_count || 0),
        },
        items: rowsRes.rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          title: r.title,
          message: r.message,
          senderName: r.sender_name || r.account_name || '',
          senderEmail: r.sender_email || r.account_email || '',
          isSignedInUser: Boolean(r.user_id),
          status: r.status,
          adminNote: r.admin_note || '',
          createdAt: new Date(r.created_at).getTime(),
          updatedAt: new Date(r.updated_at).getTime(),
        })),
        total: totalFiltered,
        page,
        pageSize,
        totalPages,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return apiError(err);
  }
}
