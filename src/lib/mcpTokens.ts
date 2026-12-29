import crypto from 'node:crypto';
import { HttpError } from './api';
import { ensureDatabaseReady, getPool } from './db';
import { normalizeDisabledServices, ServiceKey } from './services';
import { normalizeTier } from './tiers';
import { AuthUser, UserRole, WorkspaceTier } from './types';

export type McpTokenScope = 'read' | 'read_write';

export const MCP_TOKEN_PREFIX = 'folio_mcp_';
export const MAX_ACTIVE_MCP_TOKENS_PER_USER = 20;

export interface McpTokenRecord {
  id: string;
  name: string;
  tokenPrefix: string;
  scope: McpTokenScope;
  lastUsedAt: number | null;
  expiresAt: number | null;
  createdAt: number;
}

export interface McpAuthContext {
  tokenId: string;
  tokenName: string;
  scope: McpTokenScope;
  user: AuthUser;
}

export function generateMcpToken(): { rawToken: string; tokenPrefix: string; tokenHash: string } {
  const randomPart = crypto.randomBytes(32).toString('base64url');
  const rawToken = `${MCP_TOKEN_PREFIX}${randomPart}`;
  const tokenPrefix = rawToken.slice(0, 16);
  const tokenHash = hashMcpToken(rawToken);
  return { rawToken, tokenPrefix, tokenHash };
}

export function hashMcpToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function isValidMcpTokenFormat(rawToken: string): boolean {
  if (!rawToken.startsWith(MCP_TOKEN_PREFIX)) return false;
  if (rawToken.length < 32 || rawToken.length > 128) return false;
  return /^folio_mcp_[A-Za-z0-9_-]+$/.test(rawToken);
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.get('authorization');
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  return match[1].trim();
}

/**
 * Authenticate an incoming MCP request strictly via a per-user Personal Access Token.
 * Never falls back to cookies or local-owner mode, preventing CSRF and cross-user leakage.
 */
export async function authenticateMcpRequest(req: Request): Promise<McpAuthContext> {
  const rawToken = extractBearerToken(req);
  if (!rawToken || !isValidMcpTokenFormat(rawToken)) {
    throw new HttpError(401, 'Missing or malformed Bearer MCP access token.');
  }

  const tokenHash = hashMcpToken(rawToken);
  await ensureDatabaseReady();
  const pool = getPool();
  const res = await pool.query<{
    token_id: string;
    token_name: string;
    scope: McpTokenScope;
    expires_at: Date | null;
    user_id: string;
    email: string;
    name: string;
    role: string;
    tier: string | null;
    disabled_at: Date | null;
    disabled_services: string[] | null;
    mfa_enabled: boolean | null;
  }>(
    `SELECT t.id AS token_id,
            t.name AS token_name,
            t.scope,
            t.expires_at,
            u.id AS user_id,
            u.email,
            u.name,
            u.role,
            u.tier,
            u.disabled_at,
            u.disabled_services,
            COALESCE(u.mfa_enabled, false) AS mfa_enabled
     FROM user_api_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1
       AND t.revoked_at IS NULL
     LIMIT 1`,
    [tokenHash]
  );

  const row = res.rows[0];
  if (!row) {
    throw new HttpError(401, 'Invalid or revoked MCP access token.');
  }
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    throw new HttpError(401, 'MCP access token has expired.');
  }
  if (row.disabled_at) {
    throw new HttpError(403, 'Account has been disabled by an administrator.');
  }

  const role: UserRole =
    row.role === 'owner' || row.role === 'admin' ? row.role : 'member';
  const tier: WorkspaceTier = normalizeTier(row.tier);
  const disabledServices: ServiceKey[] = normalizeDisabledServices(row.disabled_services);

  // Best-effort last_used_at update (non-blocking)
  void pool
    .query(`UPDATE user_api_tokens SET last_used_at = now() WHERE id = $1`, [row.token_id])
    .catch(() => {});

  return {
    tokenId: row.token_id,
    tokenName: row.token_name,
    scope: row.scope === 'read_write' ? 'read_write' : 'read',
    user: {
      id: row.user_id,
      email: row.email,
      name: row.name,
      role,
      tier,
      isAdmin: role === 'owner' || role === 'admin',
      isDefaultLocal: false,
      disabledServices,
      mfaEnabled: Boolean(row.mfa_enabled),
    },
  };
}
