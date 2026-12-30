import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api';
import { requireAdminUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import {
  EMAIL_CATEGORIES,
  EMAIL_DELIVERY_STATUSES,
  normalizeEmailCategory,
  type EmailCategory,
  type EmailDeliveryStatus,
} from '@/lib/email/logs';

export const dynamic = 'force-dynamic';

const VALID_CATEGORIES = new Set<string>(EMAIL_CATEGORIES);
const VALID_STATUSES = new Set<string>(EMAIL_DELIVERY_STATUSES);

function parseRangeInterval(raw: string | null): { range: '24h' | '7d' | '30d' | 'all'; intervalSql: string | null } {
  const v = String(raw || '30d').trim().toLowerCase();
  if (v === '24h') return { range: '24h', intervalSql: '24 hours' };
  if (v === '7d') return { range: '7d', intervalSql: '7 days' };
  if (v === 'all') return { range: 'all', intervalSql: null };
  return { range: '30d', intervalSql: '30 days' };
}

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, '!$&');
}

/**
 * GET /api/admin/email/logs
 * Returns delivery KPIs, per-category counts, and paginated outgoing email logs.
 * Metadata only — email bodies, reset tokens, and credentials are never stored.
 */
export async function GET(req: Request) {
  try {
    await requireAdminUser();
    await ensureDatabaseReady();

    const { searchParams } = new URL(req.url);
    const { range, intervalSql } = parseRangeInterval(searchParams.get('range'));
    const statusParam = (searchParams.get('status') || 'all').trim().toLowerCase();
    const categoryParam = (searchParams.get('category') || 'all').trim().toLowerCase();
    const searchQ = (searchParams.get('q') || '').trim().slice(0, 120);

    const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
    const page = Number.isFinite(rawPage) ? Math.min(10_000, Math.max(1, rawPage)) : 1;
    const rawPageSize = Number.parseInt(searchParams.get('pageSize') || '15', 10);
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(5, rawPageSize)) : 15;
    const offset = (page - 1) * pageSize;

    const pool = getPool();

    const rangeWhere = intervalSql ? `WHERE e.created_at >= now() - interval '${intervalSql}'` : '';

    const whereClauses: string[] = [];
    const params: unknown[] = [];

    if (intervalSql) {
      whereClauses.push(`e.created_at >= now() - interval '${intervalSql}'`);
    }
    if (VALID_STATUSES.has(statusParam)) {
      params.push(statusParam);
      whereClauses.push(`e.status = $${params.length}`);
    }
    if (VALID_CATEGORIES.has(categoryParam)) {
      params.push(categoryParam);
      whereClauses.push(`e.category = $${params.length}`);
    }
    if (searchQ) {
      params.push(`%${escapeLike(searchQ)}%`);
      const p = `$${params.length}`;
      whereClauses.push(
        `(e.recipient ILIKE ${p} ESCAPE '!' OR e.subject ILIKE ${p} ESCAPE '!' OR e.error_summary ILIKE ${p} ESCAPE '!' OR e.error_code ILIKE ${p} ESCAPE '!' OR e.message_id ILIKE ${p} ESCAPE '!' OR COALESCE(a.email, '') ILIKE ${p} ESCAPE '!' OR COALESCE(t.email, '') ILIKE ${p} ESCAPE '!')`
      );
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const [statsRes, byCategoryRes, countRes, rowsRes] = await Promise.all([
      pool.query<{
        total: string;
        sent_count: string;
        failed_count: string;
        skipped_count: string;
        avg_latency_ms: string | null;
      }>(
        `SELECT
           COUNT(*)::text AS total,
           COUNT(*) FILTER (WHERE status = 'sent')::text AS sent_count,
           COUNT(*) FILTER (WHERE status = 'failed')::text AS failed_count,
           COUNT(*) FILTER (WHERE status = 'skipped')::text AS skipped_count,
           ROUND(AVG(latency_ms) FILTER (WHERE status = 'sent' AND latency_ms > 0))::text AS avg_latency_ms
         FROM email_delivery_logs e
         ${rangeWhere}`
      ),
      pool.query<{
        category: string;
        total: string;
        sent_count: string;
        failed_count: string;
        skipped_count: string;
      }>(
        `SELECT
           e.category,
           COUNT(*)::text AS total,
           COUNT(*) FILTER (WHERE e.status = 'sent')::text AS sent_count,
           COUNT(*) FILTER (WHERE e.status = 'failed')::text AS failed_count,
           COUNT(*) FILTER (WHERE e.status = 'skipped')::text AS skipped_count
         FROM email_delivery_logs e
         ${rangeWhere}
         GROUP BY e.category
         ORDER BY COUNT(*) DESC, e.category ASC`
      ),
      pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM email_delivery_logs e
         LEFT JOIN users a ON a.id = e.actor_user_id
         LEFT JOIN users t ON t.id = e.target_user_id
         ${whereSql}`,
        params
      ),
      pool.query<{
        id: string;
        category: string;
        status: EmailDeliveryStatus;
        recipient: string;
        subject: string;
        message_id: string;
        error_code: string;
        error_summary: string;
        latency_ms: number;
        actor_name: string | null;
        actor_email: string | null;
        target_name: string | null;
        target_email: string | null;
        created_at: Date;
      }>(
        `SELECT
           e.id,
           e.category,
           e.status,
           e.recipient,
           e.subject,
           e.message_id,
           e.error_code,
           e.error_summary,
           e.latency_ms,
           a.name AS actor_name,
           a.email AS actor_email,
           t.name AS target_name,
           t.email AS target_email,
           e.created_at
         FROM email_delivery_logs e
         LEFT JOIN users a ON a.id = e.actor_user_id
         LEFT JOIN users t ON t.id = e.target_user_id
         ${whereSql}
         ORDER BY e.created_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, offset]
      ),
    ]);

    const s = statsRes.rows[0];
    const total = Number(s?.total || 0);
    const sentCount = Number(s?.sent_count || 0);
    const failedCount = Number(s?.failed_count || 0);
    const skippedCount = Number(s?.skipped_count || 0);
    const attempted = sentCount + failedCount;
    const deliveryRate = attempted > 0 ? Math.round((sentCount / attempted) * 1000) / 10 : null;
    const avgLatencyMs = s?.avg_latency_ms != null ? Number(s.avg_latency_ms) : null;

    const totalFiltered = Number(countRes.rows[0]?.total || 0);
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));

    const byCategory: Array<{
      category: EmailCategory;
      total: number;
      sentCount: number;
      failedCount: number;
      skippedCount: number;
    }> = byCategoryRes.rows.map((r) => ({
      category: normalizeEmailCategory(r.category),
      total: Number(r.total || 0),
      sentCount: Number(r.sent_count || 0),
      failedCount: Number(r.failed_count || 0),
      skippedCount: Number(r.skipped_count || 0),
    }));

    return NextResponse.json(
      {
        range,
        stats: {
          total,
          sentCount,
          failedCount,
          skippedCount,
          deliveryRate,
          avgLatencyMs,
        },
        byCategory,
        items: rowsRes.rows.map((r) => ({
          id: r.id,
          category: normalizeEmailCategory(r.category),
          status: r.status,
          recipient: r.recipient || '',
          subject: r.subject || '',
          messageId: r.message_id || '',
          errorCode: r.error_code || '',
          errorSummary: r.error_summary || '',
          latencyMs: Number(r.latency_ms || 0),
          actor: r.actor_email
            ? { name: r.actor_name || r.actor_email, email: r.actor_email }
            : null,
          target: r.target_email
            ? { name: r.target_name || r.target_email, email: r.target_email }
            : null,
          createdAt: new Date(r.created_at).getTime(),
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
