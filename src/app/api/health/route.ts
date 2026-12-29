import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Lightweight health check for Vercel / uptime probes.
 * Never leaks secrets, database URLs, or internal stack traces.
 */
export async function GET() {
  try {
    await ensureDatabaseReady();
    await getPool().query('SELECT 1');
    return NextResponse.json(
      { ok: true, status: 'healthy', database: 'ok' },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    console.error('[health] Database health check failed:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { ok: false, status: 'degraded', database: 'unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
