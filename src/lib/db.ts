import { Pool, PoolClient } from 'pg';
import { runMigrations } from './migrations';

const globalForPg = globalThis as unknown as {
  folioPgPool?: Pool;
  folioSchemaReady?: Promise<void>;
};

export const DEFAULT_USER_ID =
  process.env.FOLIO_USER_ID || '00000000-0000-0000-0000-000000000001';

function resolvePoolMax(): number {
  const parsed = Number.parseInt(process.env.FOLIO_DB_POOL_MAX || '10', 10);
  if (!Number.isFinite(parsed)) return 10;
  return Math.min(100, Math.max(1, parsed));
}

export function getPool(): Pool {
  if (!globalForPg.folioPgPool) {
    const connectionString = (process.env.DATABASE_URL || '').trim();
    if (!connectionString) {
      throw new Error(
        'DATABASE_URL is not set. Configure DATABASE_URL to point at your PostgreSQL 16 + pgvector database.'
      );
    }

    const useSsl = process.env.DATABASE_SSL === 'true';
    globalForPg.folioPgPool = new Pool({
      connectionString,
      max: resolvePoolMax(),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      ...(useSsl
        ? {
            ssl: {
              rejectUnauthorized:
                process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
            },
          }
        : {}),
    });
  }
  return globalForPg.folioPgPool;
}

/**
 * Apply pending versioned migrations once per process. The advisory lock taken
 * inside runMigrations makes this safe when multiple processes start together.
 */
export async function ensureDatabaseReady(): Promise<void> {
  if (!globalForPg.folioSchemaReady) {
    globalForPg.folioSchemaReady = (async () => {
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
