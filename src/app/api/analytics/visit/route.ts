import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { getClientIp } from '@/lib/clientIp';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import {
  computeVisitorHash,
  extractReferrerHost,
  parseGeoFromHeaders,
  parseUserAgent,
  sanitizeVisitPath,
} from '@/lib/traffic';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    await enforceRateLimitAsync(req, 'analytics-visit', {
      max: 60,
      windowMs: 60_000,
    });

    const ua = req.headers.get('user-agent') || '';
    const parsedUa = parseUserAgent(ua);
    if (parsedUa.isBot) {
      return new NextResponse(null, { status: 204 });
    }

    const body = (await req.json().catch(() => null)) as {
      path?: unknown;
      referrer?: unknown;
    } | null;

    const path = sanitizeVisitPath(typeof body?.path === 'string' ? body.path : '/');
    if (path.startsWith('/api') || path.startsWith('/admin')) {
      return new NextResponse(null, { status: 204 });
    }

    const ownHost = req.headers.get('x-forwarded-host') || req.headers.get('host') || '';
    const referrerHost = extractReferrerHost(
      typeof body?.referrer === 'string' ? body.referrer : req.headers.get('referer'),
      ownHost
    );

    const ip = getClientIp(req);
    const cleanIp = ip === 'unknown' ? '' : ip;
    const geo = parseGeoFromHeaders(req.headers);
    const visitorHash = computeVisitorHash(cleanIp || 'anon', parsedUa.browser, parsedUa.os);

    await ensureDatabaseReady();
    const pool = getPool();

    // Deduplicate rapid reloads / React double-mounts within 30 seconds
    const recent = await pool.query<{ id: string }>(
      `SELECT id FROM site_visits
       WHERE visitor_hash = $1 AND path = $2 AND created_at >= now() - interval '30 seconds'
       LIMIT 1`,
      [visitorHash, path]
    );
    if (recent.rows.length > 0) {
      return new NextResponse(null, { status: 204 });
    }

    let userId: string | null = null;
    try {
      const sessionUser = await getSessionUser();
      if (sessionUser && !sessionUser.isDefaultLocal) {
        userId = sessionUser.id;
      }
    } catch {
      // Ignore auth lookup errors for anonymous visitors
    }

    await pool.query(
      `INSERT INTO site_visits
         (visitor_hash, ip_address, country, region, city, path, referrer_host, browser, os, device_type, user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        visitorHash,
        cleanIp,
        geo.country,
        geo.region,
        geo.city,
        path,
        referrerHost,
        parsedUa.browser,
        parsedUa.os,
        parsedUa.deviceType,
        userId,
      ]
    );

    // Opportunistic 90-day retention cleanup (~2% of writes)
    if (Math.random() < 0.02) {
      void pool
        .query(`DELETE FROM site_visits WHERE created_at < now() - interval '90 days'`)
        .catch(() => {});
    }

    return new NextResponse(null, { status: 204 });
  } catch {
    // Analytics should fail silently so it never surfaces errors to visitors
    return new NextResponse(null, { status: 204 });
  }
}
