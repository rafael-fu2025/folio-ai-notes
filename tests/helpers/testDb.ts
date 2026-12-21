import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

export function hasDatabase(): boolean {
  return Boolean(process.env.DATABASE_URL || process.env.TEST_DATABASE_URL);
}

function withSearchPath(baseUrl: string, schema: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);
  return url.toString();
}

/**
 * Create an isolated PostgreSQL schema and return a pool/URL scoped to it.
 * Callers must import app DB modules AFTER setting process.env.DATABASE_URL
 * to the returned connectionUrl if they want route/repo code to use the schema.
 */
export async function createTestSchema(): Promise<{
  schema: string;
  connectionUrl: string;
  adminPool: Pool;
  pool: Pool;
  cleanup: () => Promise<void>;
}> {
  const baseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  if (!baseUrl) throw new Error('DATABASE_URL or TEST_DATABASE_URL must be set for integration tests.');
  const schema = `folio_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const adminPool = new Pool({ connectionString: baseUrl, max: 2 });
  await adminPool.query(`CREATE SCHEMA "${schema}"`);
  const connectionUrl = withSearchPath(baseUrl, schema);
  const pool = new Pool({ connectionString: connectionUrl, max: 2 });
  return {
    schema,
    connectionUrl,
    adminPool,
    pool,
    cleanup: async () => {
      await pool.end().catch(() => {});
      await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
      await adminPool.end().catch(() => {});
    },
  };
}
