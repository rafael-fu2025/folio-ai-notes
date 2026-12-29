import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryMock = vi.fn();

vi.mock('@/lib/db', () => ({
  ensureDatabaseReady: vi.fn(async () => {}),
  getPool: () => ({ query: queryMock }),
  withTransaction: vi.fn(async (fn: (client: { query: typeof queryMock }) => Promise<unknown>) =>
    fn({ query: queryMock })
  ),
}));

import {
  executeMcpTool,
  getMcpToolsForScope,
  handleMcpJsonRpc,
  MCP_PROTOCOL_VERSION,
} from '@/lib/mcpServer';
import {
  extractBearerToken,
  generateMcpToken,
  hashMcpToken,
  isValidMcpTokenFormat,
  MCP_TOKEN_PREFIX,
  McpAuthContext,
} from '@/lib/mcpTokens';

const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_NOTE_ID = '22222222-2222-4222-8222-222222222222';

function makeAuth(scope: 'read' | 'read_write' = 'read'): McpAuthContext {
  return {
    tokenId: '33333333-3333-4333-8333-333333333333',
    tokenName: 'Test Token',
    scope,
    user: {
      id: USER_A_ID,
      email: 'alice@example.com',
      name: 'Alice',
      role: 'member',
      tier: 'personal',
      isAdmin: false,
      isDefaultLocal: false,
      disabledServices: [],
      mfaEnabled: true,
    },
  };
}

describe('MCP Personal Access Tokens', () => {
  it('generates prefixed high-entropy tokens and deterministic SHA-256 hashes', () => {
    const a = generateMcpToken();
    const b = generateMcpToken();
    expect(a.rawToken.startsWith(MCP_TOKEN_PREFIX)).toBe(true);
    expect(a.rawToken).not.toBe(b.rawToken);
    expect(a.tokenPrefix).toBe(a.rawToken.slice(0, 16));
    expect(a.tokenHash).toBe(hashMcpToken(a.rawToken));
    expect(a.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(isValidMcpTokenFormat(a.rawToken)).toBe(true);
    expect(isValidMcpTokenFormat('bad_token')).toBe(false);
    expect(isValidMcpTokenFormat('folio_mcp_short')).toBe(false);
    expect(isValidMcpTokenFormat('folio_mcp_invalid!chars$here_1234567890')).toBe(false);
  });

  it('extracts Bearer tokens cleanly from Authorization headers', () => {
    const req = new Request('https://example.com/api/mcp', {
      headers: { Authorization: 'Bearer folio_mcp_abcdefghijklmnopqrstuvwxyz123456' },
    });
    expect(extractBearerToken(req)).toBe('folio_mcp_abcdefghijklmnopqrstuvwxyz123456');

    const basicReq = new Request('https://example.com/api/mcp', {
      headers: { Authorization: 'Basic dXNlcjpwYXNz' },
    });
    expect(extractBearerToken(basicReq)).toBeNull();
  });
});

describe('MCP Server Protocol & Scope Isolation', () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it('hides write tools from read-only tokens and exposes them for read_write tokens', () => {
    const readTools = getMcpToolsForScope('read').map((t) => t.name);
    expect(readTools).toContain('list_notes');
    expect(readTools).toContain('search_notes');
    expect(readTools).toContain('get_note');
    expect(readTools).not.toContain('create_note');
    expect(readTools).not.toContain('update_note');

    const rwTools = getMcpToolsForScope('read_write').map((t) => t.name);
    expect(rwTools).toContain('create_note');
    expect(rwTools).toContain('update_note');
  });

  it('blocks write tool calls at execution time for read-only tokens even if invoked directly', async () => {
    const auth = makeAuth('read');
    const createRes = await executeMcpTool(auth, 'create_note', { title: 'Sneaky' });
    expect(createRes.isError).toBe(true);
    expect(createRes.content[0].text).toMatch(/Read & Write/i);
    expect(queryMock).not.toHaveBeenCalled();

    const updateRes = await executeMcpTool(auth, 'update_note', {
      noteId: OTHER_NOTE_ID,
      title: 'Overwrite',
    });
    expect(updateRes.isError).toBe(true);
    expect(updateRes.content[0].text).toMatch(/Read & Write/i);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it('handles JSON-RPC initialize, ping, notifications, and error codes', async () => {
    const auth = makeAuth('read');

    const init = await handleMcpJsonRpc(auth, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    });
    expect(init?.error).toBeUndefined();
    expect((init?.result as { protocolVersion: string }).protocolVersion).toBe(MCP_PROTOCOL_VERSION);

    const notif = await handleMcpJsonRpc(auth, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(notif).toBeNull();

    const ping = await handleMcpJsonRpc(auth, { jsonrpc: '2.0', id: 2, method: 'ping' });
    expect(ping).toEqual({ jsonrpc: '2.0', id: 2, result: {} });

    const unknown = await handleMcpJsonRpc(auth, { jsonrpc: '2.0', id: 3, method: 'foo/bar' });
    expect(unknown?.error?.code).toBe(-32601);

    const bad = await handleMcpJsonRpc(auth, 'not-an-object');
    expect(bad?.error?.code).toBe(-32600);
  });

  it('always scopes SQL queries to the authenticated user_id and excludes private notes', async () => {
    const auth = makeAuth('read');

    // list_notes
    queryMock.mockResolvedValueOnce({ rows: [] });
    await executeMcpTool(auth, 'list_notes', { limit: 10 });
    expect(queryMock).toHaveBeenCalledTimes(1);
    const [listSql, listParams] = queryMock.mock.calls[0];
    expect(listSql).toContain('n.user_id = $1');
    expect(listSql).toContain('n.is_private = false');
    expect(listParams[0]).toBe(USER_A_ID);

    // search_notes
    queryMock.mockResolvedValueOnce({ rows: [] });
    await executeMcpTool(auth, 'search_notes', { query: 'secret' });
    const [searchSql, searchParams] = queryMock.mock.calls[1];
    expect(searchSql).toContain('n.user_id = $1');
    expect(searchSql).toContain('n.is_private = false');
    expect(searchParams[0]).toBe(USER_A_ID);

    // get_note (returns generic "Note not found." when another user's note or private note is requested)
    queryMock.mockResolvedValueOnce({ rows: [] });
    const getRes = await executeMcpTool(auth, 'get_note', { noteId: OTHER_NOTE_ID });
    expect(getRes.isError).toBe(true);
    expect(getRes.content[0].text).toBe('Note not found.');
    const [getSql, getParams] = queryMock.mock.calls[2];
    expect(getSql).toContain('n.user_id = $2');
    expect(getSql).toContain('n.is_private = false');
    expect(getParams).toEqual([OTHER_NOTE_ID, USER_A_ID]);

    // list_tasks
    queryMock.mockResolvedValueOnce({ rows: [] });
    await executeMcpTool(auth, 'list_tasks', { status: 'open' });
    const [tasksSql, tasksParams] = queryMock.mock.calls[3];
    expect(tasksSql).toContain('t.user_id = $1');
    expect(tasksSql).toContain('n.user_id = $1');
    expect(tasksSql).toContain('n.is_private = false');
    expect(tasksParams[0]).toBe(USER_A_ID);

    // list_calendar_events
    queryMock.mockResolvedValueOnce({ rows: [] });
    await executeMcpTool(auth, 'list_calendar_events', {});
    const [calSql, calParams] = queryMock.mock.calls[4];
    expect(calSql).toContain('e.user_id = $1');
    expect(calSql).toContain('CASE WHEN n.is_private = true THEN NULL');
    expect(calParams[0]).toBe(USER_A_ID);
  });

  it('refuses update_note on private or non-owned notes without leaking existence', async () => {
    const auth = makeAuth('read_write');
    queryMock.mockResolvedValueOnce({ rows: [] });
    const res = await executeMcpTool(auth, 'update_note', {
      noteId: OTHER_NOTE_ID,
      title: 'Attempted Hijack',
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toBe('Note not found.');
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain('WHERE id = $1 AND user_id = $2 AND is_private = false');
    expect(params).toEqual([OTHER_NOTE_ID, USER_A_ID]);
  });
});
