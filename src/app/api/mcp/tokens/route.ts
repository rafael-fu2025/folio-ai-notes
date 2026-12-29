import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, assertSameOrigin, HttpError, readJson } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import {
  generateMcpToken,
  MAX_ACTIVE_MCP_TOKENS_PER_USER,
  McpTokenRecord,
  McpTokenScope,
} from '@/lib/mcpTokens';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const createTokenSchema = z.object({
  name: z.string().trim().min(1, 'Token name is required.').max(80),
  scope: z.enum(['read', 'read_write']).default('read'),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

function toRecord(row: {
  id: string;
  name: string;
  token_prefix: string;
  scope: string;
  last_used_at: Date | null;
  expires_at: Date | null;
  created_at: Date;
}): McpTokenRecord {
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.token_prefix,
    scope: row.scope === 'read_write' ? 'read_write' : 'read',
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at).getTime() : null,
    expiresAt: row.expires_at ? new Date(row.expires_at).getTime() : null,
    createdAt: new Date(row.created_at).getTime(),
  };
}

export async function GET() {
  try {
    const user = await requireUser();
    if (user.isDefaultLocal) {
      return NextResponse.json({ tokens: [], localMode: true });
    }
    await ensureDatabaseReady();
    const res = await getPool().query<{
      id: string;
      name: string;
      token_prefix: string;
      scope: string;
      last_used_at: Date | null;
      expires_at: Date | null;
      created_at: Date;
    }>(
      `SELECT id, name, token_prefix, scope, last_used_at, expires_at, created_at
       FROM user_api_tokens
       WHERE user_id = $1 AND revoked_at IS NULL
       ORDER BY created_at DESC`,
      [user.id]
    );
    return NextResponse.json({ tokens: res.rows.map(toRecord) });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireUser();
    if (user.isDefaultLocal) {
      throw new HttpError(400, 'Sign in to an account before creating MCP access tokens.');
    }
    await enforceRateLimitKeyAsync(`mcp:tokens:create:${user.id}`, {
      max: 20,
      windowMs: 15 * 60_000,
    });

    const body = await readJson(req, createTokenSchema, 8_192);
    await ensureDatabaseReady();
    const pool = getPool();

    const countRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total
       FROM user_api_tokens
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [user.id]
    );
    if (Number(countRes.rows[0]?.total || 0) >= MAX_ACTIVE_MCP_TOKENS_PER_USER) {
      throw new HttpError(
        400,
        `You already have ${MAX_ACTIVE_MCP_TOKENS_PER_USER} active MCP tokens. Revoke an unused token first.`
      );
    }

    const { rawToken, tokenPrefix, tokenHash } = generateMcpToken();
    const scope: McpTokenScope = body.scope;
    const expiresAt =
      typeof body.expiresInDays === 'number'
        ? new Date(Date.now() + body.expiresInDays * 24 * 60 * 60_000)
        : null;

    const insertRes = await pool.query<{
      id: string;
      name: string;
      token_prefix: string;
      scope: string;
      last_used_at: Date | null;
      expires_at: Date | null;
      created_at: Date;
    }>(
      `INSERT INTO user_api_tokens (user_id, name, token_prefix, token_hash, scope, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, token_prefix, scope, last_used_at, expires_at, created_at`,
      [user.id, body.name, tokenPrefix, tokenHash, scope, expiresAt]
    );

    return NextResponse.json(
      {
        token: rawToken,
        record: toRecord(insertRes.rows[0]),
      },
      { status: 201 }
    );
  } catch (err) {
    return apiError(err);
  }
}
