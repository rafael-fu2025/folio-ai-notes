import { Pool, PoolClient } from 'pg';
import { runMigrations } from './migrations';

const globalForPg = globalThis as unknown as {
  folioPgPool?: Pool;
  folioSchemaReady?: Promise<void>;
};

export const DEFAULT_USER_ID =
  process.env.FOLIO_USER_ID || '00000000-0000-0000-0000-000000000001';

function resolvePoolMax(): number {
  const defaultMax = process.env.VERCEL === '1' ? 8 : 10;
  const parsed = Number.parseInt(process.env.FOLIO_DB_POOL_MAX || String(defaultMax), 10);
  if (!Number.isFinite(parsed)) return defaultMax;
  return Math.min(100, Math.max(1, parsed));
}

function isSupabaseConnectionUrl(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.supabase.co') || host.endsWith('.supabase.com');
  } catch {
    return false;
  }
}

function urlRequestsSsl(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const mode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    return ['require', 'verify-ca', 'verify-full', 'prefer'].includes(mode);
  } catch {
    return false;
  }
}

/**
 * Resolve TLS options for node-postgres (`pg`).
 * - Enables TLS automatically when `DATABASE_SSL=true`, `sslmode=require`, or
 *   when connecting to Supabase (`*.supabase.co` / `*.supabase.com`).
 * - Supports optional `DATABASE_SSL_CA` (PEM or base64-encoded PEM) for strict
 *   certificate pinning on managed Postgres providers.
 */
export function buildPgSslConfig(
  connectionString: string
): false | { rejectUnauthorized: boolean; ca?: string } {
  const supabase = isSupabaseConnectionUrl(connectionString);
  const useSsl =
    process.env.DATABASE_SSL === 'true' ||
    (process.env.DATABASE_SSL !== 'false' && (supabase || urlRequestsSsl(connectionString)));

  if (!useSsl) return false;

  const rawCa = (process.env.DATABASE_SSL_CA || '').trim();
  let ca: string | undefined;
  if (rawCa) {
    ca = rawCa.includes('BEGIN CERTIFICATE')
      ? rawCa.replace(/\\n/g, '\n')
      : Buffer.from(rawCa, 'base64').toString('utf8');
  }

  const explicitReject = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED;
  let rejectUnauthorized: boolean;
  if (explicitReject === 'true') {
    rejectUnauthorized = true;
  } else if (explicitReject === 'false') {
    rejectUnauthorized = false;
  } else if (ca) {
    rejectUnauthorized = true;
  } else {
    // Supabase pooler certificates are signed by Supabase's root CA rather than
    // Node's default bundle; avoid SELF_SIGNED_CERT_IN_CHAIN unless CA is pinned.
    rejectUnauthorized = !supabase;
  }

  return ca ? { rejectUnauthorized, ca } : { rejectUnauthorized };
}

export function getPool(): Pool {
  if (!globalForPg.folioPgPool) {
    const connectionString = (process.env.DATABASE_URL || '').trim();
    if (!connectionString) {
      throw new Error(
        'DATABASE_URL is not set. Configure DATABASE_URL to point at your PostgreSQL 16 + pgvector database.'
      );
    }

    const ssl = buildPgSslConfig(connectionString);
    globalForPg.folioPgPool = new Pool({
      connectionString,
      max: resolvePoolMax(),
      idleTimeoutMillis: process.env.VERCEL === '1' ? 10000 : 30000,
      connectionTimeoutMillis: 10000,
      ...(ssl ? { ssl } : {}),
    });
  }
  return globalForPg.folioPgPool;
}

/**
 * Apply pending versioned migrations once per process. The advisory lock taken
 * inside runMigrations makes this safe when multiple processes start together.
 * Prefers `DIRECT_URL` (e.g. Supabase direct/session pooler) when configured.
 */
export async function ensureDatabaseReady(): Promise<void> {
  if (!globalForPg.folioSchemaReady) {
    globalForPg.folioSchemaReady = (async () => {
      const directUrl = (process.env.DIRECT_URL || '').trim();
      if (directUrl && directUrl !== (process.env.DATABASE_URL || '').trim()) {
        const ssl = buildPgSslConfig(directUrl);
        const migrationPool = new Pool({
          connectionString: directUrl,
          max: 1,
          connectionTimeoutMillis: 10000,
          ...(ssl ? { ssl } : {}),
        });
        const client = await migrationPool.connect();
        try {
          await runMigrations(client);
        } finally {
          client.release();
          await migrationPool.end().catch(() => {});
        }
        return;
      }
      const pool = getPool();
      const client = await pool.connect();
      try {
        await runMigrations(client);
      } finally {
        client.release();
      }
    })().catch((err) => {
      globalForPg.folioSchemaReady = undefined;
      throw err;
    });
  }
  return globalForPg.folioSchemaReady;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensureDatabaseReady();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export function formatMsToTimestamp(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function parseTimestampToMs(ts: string): number {
  const parts = ts.trim().split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  return parts[0] * 1000;
}
