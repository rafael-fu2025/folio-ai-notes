import { describe, expect, it, vi } from 'vitest';

const { queries, mockQuery } = vi.hoisted(() => {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
    queries.push({ sql, params: params || [] });
    return { rows: [], rowCount: 0 };
  });
  return { queries, mockQuery };
});

vi.mock('@/lib/db', () => ({
  ensureDatabaseReady: vi.fn(async () => undefined),
  getPool: () => ({ query: mockQuery, connect: vi.fn(), end: vi.fn() }),
  withTransaction: vi.fn(async (fn: (client: { query: typeof mockQuery }) => unknown) =>
    fn({ query: mockQuery })
  ),
}));

import { executeAgentTool } from '@/lib/ai/agentTools';
import type { AgentToolContext } from '@/lib/ai/agentTypes';
import type { AuthUser } from '@/lib/types';

const USER: AuthUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'test@example.com',
  name: 'Test User',
  role: 'owner',
  isAdmin: true,
};

function ctxWithNotebook(notebook: { id: string | null; name: string }): AgentToolContext {
  return { userId: USER.id, user: USER, notebook };
}

describe('list_notes notebook scope SQL', () => {
  it('builds valid SQL for an Unfiled notebook chat', async () => {
    queries.length = 0;
    const res = await executeAgentTool(
      'list_notes',
      {},
      ctxWithNotebook({ id: null, name: 'Unfiled' })
    );
    expect(res.error).not.toBe(true);
    const listQuery = queries.find((q) => q.sql.includes('FROM notes n'));
    expect(listQuery).toBeTruthy();
    expect(listQuery!.sql).not.toMatch(/AND\s+AND/i);
    expect(listQuery!.sql).toContain(
      'WHERE n.user_id = $1 AND n.is_private = false AND n.is_archived = $2 AND n.notebook_id IS NULL'
    );
    expect(listQuery!.sql).toContain('LIMIT $3');
    expect(listQuery!.params).toEqual([USER.id, false, 20]);
  });

  it('binds the notebook id and limit parameter in order', async () => {
    queries.length = 0;
    const res = await executeAgentTool(
      'list_notes',
      { limit: 5 },
      ctxWithNotebook({ id: '11111111-1111-4111-8111-111111111111', name: 'Alpha' })
    );
    expect(res.error).not.toBe(true);
    const listQuery = queries.find((q) => q.sql.includes('FROM notes n'));
    expect(listQuery).toBeTruthy();
    expect(listQuery!.sql).not.toMatch(/AND\s+AND/i);
    expect(listQuery!.sql).toContain('AND n.notebook_id = $3');
    expect(listQuery!.sql).toContain('LIMIT $4');
    expect(listQuery!.params).toEqual([
      USER.id,
      false,
      '11111111-1111-4111-8111-111111111111',
      5,
    ]);
  });

  it('keeps the emptyOnly filter valid inside a notebook chat', async () => {
    queries.length = 0;
    const res = await executeAgentTool(
      'list_notes',
      { emptyOnly: true },
      ctxWithNotebook({ id: null, name: 'Unfiled' })
    );
    expect(res.error).not.toBe(true);
    const listQuery = queries.find((q) => q.sql.includes('FROM notes n'));
    expect(listQuery).toBeTruthy();
    expect(listQuery!.sql).not.toMatch(/AND\s+AND/i);
    expect(listQuery!.sql).toContain("btrim(n.title) = ''");
    expect(listQuery!.sql).toContain('AND n.notebook_id IS NULL');
  });
});
