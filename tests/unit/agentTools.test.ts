import { describe, expect, it, vi } from 'vitest';
import { HttpError } from '@/lib/api';
import {
  TOOL_DEFINITIONS,
  executeAgentTool,
  failFromNoteMutationError,
  getActiveToolDefinitions,
  isKnownTool,
  replaceNoteText,
  WRITE_TOOL_NAMES,
} from '@/lib/ai/agentTools';
import type { AgentToolContext } from '@/lib/ai/agentTypes';
import type { AuthUser } from '@/lib/types';

const USER: AuthUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'test@example.com',
  name: 'Test User',
  role: 'owner',
  isAdmin: true,
};

const CTX: AgentToolContext = { userId: USER.id, user: USER };

describe('TOOL_DEFINITIONS', () => {
  it('exposes unique, well-formed OpenAI function tools', () => {
    const names = TOOL_DEFINITIONS.map((t) => t.function.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of TOOL_DEFINITIONS) {
      expect(tool.type).toBe('function');
      expect(tool.function.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(tool.function.description.length).toBeGreaterThan(10);
      expect(tool.function.parameters).toMatchObject({ type: 'object' });
    }
  });
});

describe('getActiveToolDefinitions', () => {
  it('returns all tools when nothing is disabled', () => {
    expect(getActiveToolDefinitions().map((t) => t.function.name)).toEqual(
      TOOL_DEFINITIONS.map((t) => t.function.name)
    );
    expect(getActiveToolDefinitions({ disabled: [] })).toHaveLength(TOOL_DEFINITIONS.length);
  });

  it('filters out disabled tool names', () => {
    const active = getActiveToolDefinitions({ disabled: ['get_current_datetime', 'create_note'] });
    const names = active.map((t) => t.function.name);
    expect(names).not.toContain('get_current_datetime');
    expect(names).not.toContain('create_note');
    expect(active).toHaveLength(TOOL_DEFINITIONS.length - 2);
  });

  it('ignores unknown and blank disabled names', () => {
    const active = getActiveToolDefinitions({ disabled: ['not_a_tool', '  ', ''] });
    expect(active).toHaveLength(TOOL_DEFINITIONS.length);
  });
});

describe('isKnownTool', () => {
  it('recognizes every registered tool and rejects unknown names', () => {
    for (const tool of TOOL_DEFINITIONS) expect(isKnownTool(tool.function.name)).toBe(true);
    expect(isKnownTool('drop_database')).toBe(false);
    expect(isKnownTool('')).toBe(false);
  });

  it('write tool names are all registered tools', () => {
    for (const name of Array.from(WRITE_TOOL_NAMES)) expect(isKnownTool(name)).toBe(true);
    expect(WRITE_TOOL_NAMES.size).toBeGreaterThan(0);
  });
});

describe('executeAgentTool validation paths (no DB required)', () => {
  it('returns an error JSON listing available tools for an unknown tool', async () => {
    const res = await executeAgentTool('bogus_tool', {}, CTX);
    expect(res.error).toBe(true);
    const parsed = JSON.parse(res.output) as { error: string };
    expect(parsed.error).toContain('Unknown tool: bogus_tool');
    for (const tool of TOOL_DEFINITIONS) {
      expect(parsed.error).toContain(tool.function.name);
    }
  });

  it('get_current_datetime succeeds without touching the database', async () => {
    const res = await executeAgentTool('get_current_datetime', {}, CTX);
    expect(res.error).toBe(false);
    const parsed = JSON.parse(res.output) as { iso: string; weekday: string };
    expect(Number.isNaN(Date.parse(parsed.iso))).toBe(false);
    expect(parsed.weekday.length).toBeGreaterThan(2);
  });

  it('get_note rejects missing or invalid UUIDs before any DB access', async () => {
    const missing = await executeAgentTool('get_note', {}, CTX);
    expect(missing.error).toBe(true);
    expect(JSON.parse(missing.output).error).toMatch(/noteId/);

    for (const args of [{ noteId: 'not-a-uuid' }, { noteId: 123 }]) {
      const res = await executeAgentTool('get_note', args as Record<string, unknown>, CTX);
      expect(res.error).toBe(true);
      const parsed = JSON.parse(res.output) as { error: string };
      if (typeof args.noteId === 'string') {
        expect(parsed.error).toMatch(/noteId must be a valid UUID/);
      } else {
        expect(parsed.error).toMatch(/noteId/);
      }
    }
  });

  it('append_to_note rejects invalid UUIDs and invalid content before any DB access', async () => {
    const badId = await executeAgentTool(
      'append_to_note',
      { noteId: 'nope', content: 'hello' },
      CTX
    );
    expect(badId.error).toBe(true);
    expect(JSON.parse(badId.output).error).toMatch(/noteId must be a valid UUID/);

    const missingContent = await executeAgentTool(
      'append_to_note',
      { noteId: '00000000-0000-0000-0000-000000000002', content: '' },
      CTX
    );
    expect(missingContent.error).toBe(true);
    expect(JSON.parse(missingContent.output).error).toMatch(/content/);
  });

  it('exposes full note-editing tools and marks them as writes', () => {
    for (const name of ['replace_note_content', 'update_note', 'delete_note']) {
      expect(isKnownTool(name)).toBe(true);
      expect(WRITE_TOOL_NAMES.has(name)).toBe(true);
    }
  });

  it('replace_note_content rejects invalid UUIDs before any DB access', async () => {
    const res = await executeAgentTool(
      'replace_note_content',
      { noteId: 'nope', content: 'new body' },
      CTX
    );
    expect(res.error).toBe(true);
    expect(JSON.parse(res.output).error).toMatch(/noteId must be a valid UUID/);
  });

  it('update_note validates UUID, requires a change, and requires replace with find', async () => {
    const badId = await executeAgentTool('update_note', { noteId: 'nope', title: 'X' }, CTX);
    expect(badId.error).toBe(true);
    expect(JSON.parse(badId.output).error).toMatch(/noteId must be a valid UUID/);

    const noteId = '00000000-0000-0000-0000-000000000002';
    const noFields = await executeAgentTool('update_note', { noteId }, CTX);
    expect(noFields.error).toBe(true);
    expect(JSON.parse(noFields.output).error).toMatch(/at least one field/);

    const findOnly = await executeAgentTool('update_note', { noteId, find: 'old' }, CTX);
    expect(findOnly.error).toBe(true);
    expect(JSON.parse(findOnly.output).error).toMatch(/replace/);
  });

  it('delete_note rejects invalid UUIDs before any DB access', async () => {
    const res = await executeAgentTool('delete_note', { noteId: 'nope' }, CTX);
    expect(res.error).toBe(true);
    expect(JSON.parse(res.output).error).toMatch(/noteId must be a valid UUID/);
  });

  it('add_flashcards rejects invalid UUIDs, malformed cards and empty card lists', async () => {
    const badId = await executeAgentTool(
      'add_flashcards',
      { noteId: 'nope', cards: [{ front: 'q', back: 'a' }] },
      CTX
    );
    expect(badId.error).toBe(true);
    expect(JSON.parse(badId.output).error).toMatch(/noteId must be a valid UUID/);

    const noCards = await executeAgentTool(
      'add_flashcards',
      { noteId: '00000000-0000-0000-0000-000000000002', cards: [] },
      CTX
    );
    expect(noCards.error).toBe(true);
    expect(JSON.parse(noCards.output).error).toMatch(/cards/);

    const badCard = await executeAgentTool(
      'add_flashcards',
      { noteId: '00000000-0000-0000-0000-000000000002', cards: [{ front: '', back: 'a' }] },
      CTX
    );
    expect(badCard.error).toBe(true);
    expect(JSON.parse(badCard.output).error).toMatch(/front/);
  });

  it('create_note requires a non-empty title', async () => {
    const res = await executeAgentTool('create_note', { title: '   ', content: 'body' }, CTX);
    expect(res.error).toBe(true);
    expect(JSON.parse(res.output).error).toMatch(/title/);
  });

  it('create_calendar_event validates dates before any DB access', async () => {
    const badStart = await executeAgentTool(
      'create_calendar_event',
      { title: 'Meet', startTime: 'not-a-date' },
      CTX
    );
    expect(badStart.error).toBe(true);
    expect(JSON.parse(badStart.output).error).toMatch(/startTime/);

    const badEnd = await executeAgentTool(
      'create_calendar_event',
      {
        title: 'Meet',
        startTime: '2026-12-22T10:00:00.000Z',
        endTime: '2026-12-22T09:00:00.000Z',
      },
      CTX
    );
    expect(badEnd.error).toBe(true);
    expect(JSON.parse(badEnd.output).error).toMatch(/endTime must be after startTime/);
  });

  it('validates search/list argument bounds before any DB access', async () => {
    const emptyQuery = await executeAgentTool('search_notes', { query: '   ' }, CTX);
    expect(emptyQuery.error).toBe(true);
    expect(JSON.parse(emptyQuery.output).error).toMatch(/query/);

    const overLimit = await executeAgentTool('list_notes', { limit: 999 }, CTX);
    expect(overLimit.error).toBe(true);
    expect(JSON.parse(overLimit.output).error).toMatch(/limit/);

    const badDates = await executeAgentTool(
      'list_calendar_events',
      { from: 'garbage' },
      CTX
    );
    expect(badDates.error).toBe(true);
    expect(JSON.parse(badDates.output).error).toMatch(/from must be a valid ISO/);
  });

  it('calendar get/open/update/delete tools validate UUIDs before any DB access', async () => {
    for (const tool of [
      'get_calendar_event',
      'open_calendar_event',
      'update_calendar_event',
      'delete_calendar_event',
    ]) {
      const missing = await executeAgentTool(tool, {}, CTX);
      expect(missing.error).toBe(true);
      expect(JSON.parse(missing.output).error).toMatch(/eventId/);

      const bad = await executeAgentTool(tool, { eventId: 'not-a-uuid' }, CTX);
      expect(bad.error).toBe(true);
      expect(JSON.parse(bad.output).error).toMatch(/eventId must be a valid UUID/);
    }
  });

  it('update_calendar_event validates dates and requires at least one field before DB access', async () => {
    const noFields = await executeAgentTool(
      'update_calendar_event',
      { eventId: '00000000-0000-0000-0000-000000000002' },
      CTX
    );
    expect(noFields.error).toBe(true);
    expect(JSON.parse(noFields.output).error).toMatch(/at least one field/);

    const badStart = await executeAgentTool(
      'update_calendar_event',
      { eventId: '00000000-0000-0000-0000-000000000002', startTime: 'nope' },
      CTX
    );
    expect(badStart.error).toBe(true);
    expect(JSON.parse(badStart.output).error).toMatch(/startTime/);
  });
});

describe('replaceNoteText', () => {
  it('treats $-patterns literally when replaceAll is false', () => {
    expect(replaceNoteText('price: X, next: X', 'X', '$& $$ $1', false)).toBe(
      'price: $& $$ $1, next: X'
    );
  });

  it('replaces all occurrences literally when replaceAll is true', () => {
    expect(replaceNoteText('a X b X c', 'X', '$&', true)).toBe('a $& b $& c');
  });
});

describe('failFromNoteMutationError', () => {
  it('preserves privacy lock message', () => {
    const res = failFromNoteMutationError(new Error('PRIVATE'), 'unexpected');
    expect(res.error).toBe(true);
    expect(JSON.parse(res.output).error).toMatch(/privacy-locked/);
  });

  it('preserves HttpError status and message', () => {
    const notFound = failFromNoteMutationError(new HttpError(404, 'Note not found.'), 'unexpected');
    expect(JSON.parse(notFound.output)).toMatchObject({
      error: 'Note not found.',
      error_code: 'not_found',
      status: 404,
    });

    const forbidden = failFromNoteMutationError(
      new HttpError(403, 'Notebook limit reached.'),
      'unexpected'
    );
    expect(JSON.parse(forbidden.output)).toMatchObject({
      error: 'Notebook limit reached.',
      error_code: 'http_error',
      status: 403,
    });
  });

  it('reports unexpected errors as internal_error instead of not_found', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = failFromNoteMutationError(new Error('connection reset'), 'Update failed.');
      expect(res.error).toBe(true);
      expect(JSON.parse(res.output)).toMatchObject({
        error: 'Update failed.',
        error_code: 'internal_error',
      });
    } finally {
      spy.mockRestore();
    }
  });
});
