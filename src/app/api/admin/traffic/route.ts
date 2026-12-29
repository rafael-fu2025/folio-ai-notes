import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api';
import { requireAdminUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { maskIpAddress, parseTrafficRange } from '@/lib/traffic';

export const dynamic = 'force-dynamic';

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, '!$&');
}

export async function GET(req: Request) {
  try {
    await requireAdminUser();
    await ensureDatabaseReady();

    const { searchParams } = new URL(req.url);
    const { range, intervalSql } = parseTrafficRange(searchParams.get('range'));
    const countryFilter = (searchParams.get('country') || '').trim().toUpperCase();
    const validCountry = /^[A-Z]{2}$/.test(countryFilter) ? countryFilter : '';
    const searchQ = (searchParams.get('q') || '').trim().slice(0, 120);
    const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
    const page = Number.isFinite(rawPage) ? Math.min(10_000, Math.max(1, rawPage)) : 1;
    const rawPageSize = Number.parseInt(searchParams.get('pageSize') || '25', 10);
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(10, rawPageSize)) : 25;
    const offset = (page - 1) * pageSize;

    const pool = getPool();
    const sinceRes = await pool.query<{ since: string }>(
      `SELECT (now() - $1::interval)::text AS since`,
      [intervalSql]
    );
    const since = sinceRes.rows[0]?.since ?? new Date(Date.now() - 7 * 86400_000).toISOString();

    // Summary KPIs
    const [
      summaryRes,
      trendRes,
      countriesRes,
      citiesRes,
      pagesRes,
      referrersRes,
      devicesRes,
    ] = await Promise.all([
      pool.query<{
        total_visits: string;
        unique_visitors: string;
        unique_ips: string;
        signed_in_visits: string;
        anonymous_visits: string;
      }>(
        `SELECT
           COUNT(*)::text AS total_visits,
           COUNT(DISTINCT visitor_hash)::text AS unique_visitors,
           COUNT(DISTINCT NULLIF(ip_address, ''))::text AS unique_ips,
           COUNT(*) FILTER (WHERE user_id IS NOT NULL)::text AS signed_in_visits,
           COUNT(*) FILTER (WHERE user_id IS NULL)::text AS anonymous_visits
         FROM site_visits
         WHERE created_at >= $1::timestamptz`,
        [since]
      ),
      pool.query<{
        bucket: string;
        visits: string;
        unique_visitors: string;
      }>(
        range === '24h'
          ? `SELECT
               to_char(date_trunc('hour', created_at), 'HH24:00') AS bucket,
               COUNT(*)::text AS visits,
               COUNT(DISTINCT visitor_hash)::text AS unique_visitors
             FROM site_visits
             WHERE created_at >= $1::timestamptz
             GROUP BY date_trunc('hour', created_at)
             ORDER BY date_trunc('hour', created_at) ASC`
          : `SELECT
               to_char(date_trunc('day', created_at), 'Mon DD') AS bucket,
               COUNT(*)::text AS visits,
               COUNT(DISTINCT visitor_hash)::text AS unique_visitors
             FROM site_visits
             WHERE created_at >= $1::timestamptz
             GROUP BY date_trunc('day', created_at)
             ORDER BY date_trunc('day', created_at) ASC`,
        [since]
      ),
      pool.query<{
        country: string;
        visits: string;
        unique_visitors: string;
      }>(
        `SELECT
           COALESCE(NULLIF(country, ''), 'Unknown') AS country,
           COUNT(*)::text AS visits,
           COUNT(DISTINCT visitor_hash)::text AS unique_visitors
         FROM site_visits
         WHERE created_at >= $1::timestamptz
         GROUP BY COALESCE(NULLIF(country, ''), 'Unknown')
         ORDER BY COUNT(DISTINCT visitor_hash) DESC, COUNT(*) DESC
         LIMIT 12`,
        [since]
      ),
      pool.query<{
        city: string;
        region: string;
        country: string;
        visits: string;
        unique_visitors: string;
      }>(
        `SELECT
           COALESCE(NULLIF(city, ''), 'Unknown') AS city,
           COALESCE(region, '') AS region,
           COALESCE(NULLIF(country, ''), '') AS country,
           COUNT(*)::text AS visits,
           COUNT(DISTINCT visitor_hash)::text AS unique_visitors
         FROM site_visits
         WHERE created_at >= $1::timestamptz
         GROUP BY COALESCE(NULLIF(city, ''), 'Unknown'), COALESCE(region, ''), COALESCE(NULLIF(country, ''), '')
         ORDER BY COUNT(DISTINCT visitor_hash) DESC, COUNT(*) DESC
         LIMIT 12`,
        [since]
      ),
      pool.query<{
        path: string;
        visits: string;
        unique_visitors: string;
      }>(
        `SELECT
           path,
           COUNT(*)::text AS visits,
           COUNT(DISTINCT visitor_hash)::text AS unique_visitors
         FROM site_visits
         WHERE created_at >= $1::timestamptz
         GROUP BY path
         ORDER BY COUNT(*) DESC
         LIMIT 10`,
        [since]
      ),
      pool.query<{
        referrer: string;
        visits: string;
      }>(
        `SELECT
           COALESCE(NULLIF(referrer_host, ''), 'Direct / None') AS referrer,
           COUNT(*)::text AS visits
         FROM site_visits
         WHERE created_at >= $1::timestamptz
         GROUP BY COALESCE(NULLIF(referrer_host, ''), 'Direct / None')
         ORDER BY COUNT(*) DESC
         LIMIT 8`,
        [since]
      ),
      pool.query<{
        device_type: string;
        visits: string;
      }>(
        `SELECT
           device_type,
           COUNT(*)::text AS visits
         FROM site_visits
         WHERE created_at >= $1::timestamptz
         GROUP BY device_type`,
        [since]
      ),
    ]);

    // Build filtered WHERE clause for recent visitors table
    const whereClauses = [`v.created_at >= $1::timestamptz`];
    const params: unknown[] = [since];
    if (validCountry) {
      params.push(validCountry);
      whereClauses.push(`v.country = $${params.length}`);
    }
    if (searchQ) {
      params.push(`%${escapeLike(searchQ)}%`);
      const p = `$${params.length}`;
      whereClauses.push(
        `(v.ip_address ILIKE ${p} ESCAPE '!' OR v.city ILIKE ${p} ESCAPE '!' OR v.country ILIKE ${p} ESCAPE '!' OR v.path ILIKE ${p} ESCAPE '!' OR COALESCE(u.email, '') ILIKE ${p} ESCAPE '!' OR COALESCE(u.name, '') ILIKE ${p} ESCAPE '!')`
      );
    }
    const whereSql = whereClauses.join(' AND ');

    const countRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total
       FROM site_visits v
       LEFT JOIN users u ON u.id = v.user_id
       WHERE ${whereSql}`,
      params
    );
    const totalFiltered = Number(countRes.rows[0]?.total || 0);
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));

    const recentRes = await pool.query<{
      id: string;
      visitor_hash: string;
      ip_address: string;
      country: string;
      region: string;
      city: string;
      path: string;
      referrer_host: string;
      browser: string;
      os: string;
      device_type: string;
      user_email: string | null;
      user_name: string | null;
      created_at: string;
    }>(
      `SELECT
         v.id,
         v.visitor_hash,
         v.ip_address,
         v.country,
         v.region,
         v.city,
         v.path,
         v.referrer_host,
         v.browser,
         v.os,
         v.device_type,
         u.email AS user_email,
         u.name AS user_name,
         v.created_at
       FROM site_visits v
       LEFT JOIN users u ON u.id = v.user_id
       WHERE ${whereSql}
       ORDER BY v.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset]
    );

    const summaryRow = summaryRes.rows[0];
    const devices = { desktop: 0, mobile: 0, tablet: 0 };
    for (const row of devicesRes.rows) {
      if (row.device_type === 'mobile') devices.mobile = Number(row.visits || 0);
      else if (row.device_type === 'tablet') devices.tablet = Number(row.visits || 0);
      else devices.desktop += Number(row.visits || 0);
    }

    const byCountry = countriesRes.rows.map((r) => ({
      country: r.country,
      visits: Number(r.visits || 0),
      uniqueVisitors: Number(r.unique_visitors || 0),
    }));

    const topLocationRow = citiesRes.rows.find((c) => c.city !== 'Unknown') || citiesRes.rows[0];
    const topLocation = topLocationRow
      ? [topLocationRow.city !== 'Unknown' ? topLocationRow.city : '', topLocationRow.country]
          .filter(Boolean)
          .join(', ') || 'Unknown'
      : 'No data yet';

    return NextResponse.json(
      {
        range,
        summary: {
          totalVisits: Number(summaryRow?.total_visits || 0),
          uniqueVisitors: Number(summaryRow?.unique_visitors || 0),
          uniqueIps: Number(summaryRow?.unique_ips || 0),
          signedInVisits: Number(summaryRow?.signed_in_visits || 0),
          anonymousVisits: Number(summaryRow?.anonymous_visits || 0),
          topLocation,
        },
        trend: trendRes.rows.map((r) => ({
          bucket: r.bucket,
          visits: Number(r.visits || 0),
          uniqueVisitors: Number(r.unique_visitors || 0),
        })),
        byCountry,
        byCity: citiesRes.rows.map((r) => ({
          city: r.city,
          region: r.region,
          country: r.country,
          visits: Number(r.visits || 0),
          uniqueVisitors: Number(r.unique_visitors || 0),
        })),
        byPage: pagesRes.rows.map((r) => ({
          path: r.path,
          visits: Number(r.visits || 0),
          uniqueVisitors: Number(r.unique_visitors || 0),
        })),
        byReferrer: referrersRes.rows.map((r) => ({
          referrer: r.referrer,
          visits: Number(r.visits || 0),
        })),
        byDevice: devices,
        recent: {
          items: recentRes.rows.map((r) => ({
            id: r.id,
            visitorHash: r.visitor_hash,
            ipAddress: r.ip_address || 'Unknown',
            maskedIp: maskIpAddress(r.ip_address),
            country: r.country || '',
            region: r.region || '',
            city: r.city || '',
            path: r.path || '/',
            referrerHost: r.referrer_host || '',
            browser: r.browser || 'Unknown',
            os: r.os || 'Unknown',
            deviceType: r.device_type || 'desktop',
            userEmail: r.user_email,
            userName: r.user_name,
            createdAt: new Date(r.created_at).getTime(),
          })),
          total: totalFiltered,
          page,
          pageSize,
          totalPages,
        },
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return apiError(err);
  }
}
