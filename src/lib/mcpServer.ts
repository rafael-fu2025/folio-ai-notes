import { z } from 'zod';
import { ensureDatabaseReady, getPool, withTransaction } from './db';
import { McpAuthContext, McpTokenScope } from './mcpTokens';
import { publishWorkspaceEvent } from './realtime';
import { assertNoteCapacity } from './tierGuards';
import { NoteType } from './types';
import { resolveNotebookByName, syncNoteDerivedTables } from './workspaceRepo';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-03-26', '2024-11-05']);

const NOTE_TYPES: readonly NoteType[] = [
  'Note',
  'Meeting',
  'Spec',
  'Research',
  'Daily',
  'Web Clip',
  'Person',
  'Book',
  'Project',
];

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  requiredScope: McpTokenScope;
  inputSchema: Record<string, unknown>;
}

const ALL_TOOLS: McpToolDefinition[] = [
  {
    name: 'list_notebooks',
    description:
      'List all notebooks belonging to the authenticated user along with counts of non-private, non-archived notes.',
    requiredScope: 'read',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'list_notes',
    description:
      'List the authenticated user’s non-private notes with metadata and short previews. Private-locked notes are always excluded.',
    requiredScope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        notebook: {
          type: 'string',
          description: 'Optional notebook name to filter by (use "Unfiled" for notes without a notebook).',
        },
        tag: { type: 'string', description: 'Optional tag to filter by.' },
        includeArchived: {
          type: 'boolean',
          description: 'Include archived notes (default false).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum notes to return (default 20, max 50).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_notes',
    description:
      'Search the authenticated user’s non-private, non-archived notes by keyword across titles, content, and tags.',
    requiredScope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 200, description: 'Search query string.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 25,
          description: 'Maximum results to return (default 10, max 25).',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_note',
    description:
      'Retrieve the full Markdown content and metadata of one note owned by the authenticated user. Refuses private-locked notes.',
    requiredScope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: 'UUID of the note to retrieve.' },
      },
      required: ['noteId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_tasks',
    description:
      'List checklist tasks extracted from the authenticated user’s non-private, non-archived notes.',
    requiredScope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['open', 'done', 'all'],
          description: 'Filter tasks by completion state (default "open").',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum tasks to return (default 25, max 50).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_calendar_events',
    description: 'List upcoming or recent calendar events belonging to the authenticated user.',
    requiredScope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        fromIso: { type: 'string', description: 'Optional ISO-8601 start date filter.' },
        toIso: { type: 'string', description: 'Optional ISO-8601 end date filter.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum events to return (default 25, max 50).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_note',
    description:
      'Create a new note in the authenticated user’s workspace. Requires a Read & Write MCP token.',
    requiredScope: 'read_write',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', maxLength: 500, description: 'Note title.' },
        content: { type: 'string', maxLength: 200000, description: 'Markdown note body.' },
        notebook: { type: 'string', maxLength: 120, description: 'Optional notebook name.' },
        noteType: {
          type: 'string',
          enum: [...NOTE_TYPES],
          description: 'Note type (default "Note").',
        },
        tags: {
          type: 'array',
          items: { type: 'string', maxLength: 64 },
          maxItems: 30,
          description: 'Optional list of tags.',
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_note',
    description:
      'Update title, content, notebook, or tags of a non-private note owned by the authenticated user. Requires a Read & Write MCP token.',
    requiredScope: 'read_write',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: 'UUID of the note to update.' },
        title: { type: 'string', maxLength: 500 },
        content: { type: 'string', maxLength: 200000 },
        notebook: { type: 'string', maxLength: 120 },
        tags: {
          type: 'array',
          items: { type: 'string', maxLength: 64 },
          maxItems: 30,
        },
      },
      required: ['noteId'],
      additionalProperties: false,
    },
  },
];

export function getMcpToolsForScope(scope: McpTokenScope) {
  return ALL_TOOLS.filter((t) => scope === 'read_write' || t.requiredScope === 'read').map(
    ({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })
  );
}

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, '!$&');
}

export interface McpToolResult {
  isError?: boolean;
  content: Array<{ type: 'text'; text: string }>;
}

function toolOk(payload: unknown): McpToolResult {
  return {
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function toolErr(message: string): McpToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
  };
}

const listNotesArgsSchema = z.object({
  notebook: z.string().trim().max(120).optional(),
  tag: z.string().trim().max(64).optional(),
  includeArchived: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const searchNotesArgsSchema = z.object({
  query: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(25).optional(),
});

const getNoteArgsSchema = z.object({
  noteId: z.string().regex(uuidRegex, 'Invalid noteId UUID'),
});

const listTasksArgsSchema = z.object({
  status: z.enum(['open', 'done', 'all']).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const listCalendarArgsSchema = z.object({
  fromIso: z.string().max(64).optional(),
  toIso: z.string().max(64).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const createNoteArgsSchema = z.object({
  title: z.string().trim().min(1).max(500),
  content: z.string().max(200_000).optional(),
  notebook: z.string().trim().max(120).optional(),
  noteType: z
    .enum(['Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip', 'Person', 'Book', 'Project'])
    .optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(30).optional(),
});

const updateNoteArgsSchema = z.object({
  noteId: z.string().regex(uuidRegex, 'Invalid noteId UUID'),
  title: z.string().trim().min(1).max(500).optional(),
  content: z.string().max(200_000).optional(),
  notebook: z.string().trim().max(120).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(30).optional(),
});

export type McpToolRunner = (
  auth: McpAuthContext,
  toolName: string,
  rawArgs: Record<string, unknown>
) => Promise<{ isError?: boolean; content: Array<{ type: 'text'; text: string }> }>;

export async function executeMcpTool(
  auth: McpAuthContext,
  toolName: string,
  rawArgs: Record<string, unknown>
): Promise<{ isError?: boolean; content: Array<{ type: 'text'; text: string }> }> {
  const def = ALL_TOOLS.find((t) => t.name === toolName);
  if (!def) {
    return toolErr(`Unknown tool: ${toolName}`);
  }
  if (def.requiredScope === 'read_write' && auth.scope !== 'read_write') {
    return toolErr(
      `Tool "${toolName}" requires a Read & Write MCP token. Your current token is Read-Only.`
    );
  }

  await ensureDatabaseReady();
  const pool = getPool();
  const userId = auth.user.id;

  switch (toolName) {
    case 'list_notebooks': {
      const res = await pool.query<{
        id: string;
        name: string;
        note_count: string;
        created_at: Date;
      }>(
        `SELECT nb.id,
                nb.name,
                nb.created_at,
                COUNT(n.id)::text AS note_count
         FROM notebooks nb
         LEFT JOIN notes n
           ON n.notebook_id = nb.id
          AND n.user_id = $1
          AND n.is_archived = false
          AND n.is_private = false
         WHERE nb.user_id = $1
         GROUP BY nb.id, nb.name, nb.created_at
         ORDER BY nb.name ASC`,
        [userId]
      );
      return toolOk({
        notebooks: res.rows.map((r) => ({
          id: r.id,
          name: r.name,
          noteCount: Number(r.note_count || 0),
          createdAt: new Date(r.created_at).toISOString(),
        })),
      });
    }

    case 'list_notes': {
      const parsed = listNotesArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return toolErr(`Invalid arguments: ${parsed.error.issues[0]?.message}`);
      const { notebook, tag, includeArchived = false, limit = 20 } = parsed.data;

      const conditions: string[] = ['n.user_id = $1', 'n.is_private = false'];
      const params: unknown[] = [userId];
      const addParam = (v: unknown) => {
        params.push(v);
        return `$${params.length}`;
      };

      if (!includeArchived) {
        conditions.push('n.is_archived = false');
      }
      if (notebook) {
        if (notebook === 'Unfiled') {
          conditions.push('n.notebook_id IS NULL');
        } else {
          conditions.push(`nb.name = ${addParam(notebook)}`);
        }
      }
      if (tag) {
        conditions.push(`${addParam(tag)} = ANY(n.tags)`);
      }

      const limitPlaceholder = addParam(limit);
      const res = await pool.query<{
        id: string;
        title: string;
        notebook_name: string | null;
        note_type: NoteType;
        tags: string[] | null;
        is_pinned: boolean;
        is_archived: boolean;
        content_md: string;
        updated_at: Date;
      }>(
        `SELECT n.id, n.title, nb.name AS notebook_name, n.note_type, n.tags,
                n.is_pinned, n.is_archived, n.content_md, n.updated_at
         FROM notes n
         LEFT JOIN notebooks nb ON nb.id = n.notebook_id AND nb.user_id = $1
         WHERE ${conditions.join(' AND ')}
         ORDER BY n.is_pinned DESC, n.updated_at DESC
         LIMIT ${limitPlaceholder}`,
        params
      );

      return toolOk({
        notes: res.rows.map((r) => ({
          id: r.id,
          title: r.title || 'Untitled Note',
          notebook: r.notebook_name || 'Unfiled',
          noteType: r.note_type,
          tags: r.tags ?? [],
          pinned: r.is_pinned,
          archived: r.is_archived,
          snippet: (r.content_md || '').slice(0, 220),
          updatedAt: new Date(r.updated_at).toISOString(),
        })),
      });
    }

    case 'search_notes': {
      const parsed = searchNotesArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return toolErr(`Invalid arguments: ${parsed.error.issues[0]?.message}`);
      const { query, limit = 10 } = parsed.data;
      const likePattern = `%${escapeLike(query)}%`;

      const res = await pool.query<{
        id: string;
        title: string;
        notebook_name: string | null;
        note_type: NoteType;
        tags: string[] | null;
        content_md: string;
        updated_at: Date;
      }>(
        `SELECT n.id, n.title, nb.name AS notebook_name, n.note_type, n.tags, n.content_md, n.updated_at
         FROM notes n
         LEFT JOIN notebooks nb ON nb.id = n.notebook_id AND nb.user_id = $1
         WHERE n.user_id = $1
           AND n.is_private = false
           AND n.is_archived = false
           AND (
             n.title ILIKE $2 ESCAPE '!'
             OR n.content_md ILIKE $2 ESCAPE '!'
             OR EXISTS (
               SELECT 1 FROM unnest(n.tags) AS t WHERE t ILIKE $2 ESCAPE '!'
             )
           )
         ORDER BY
           CASE WHEN n.title ILIKE $2 ESCAPE '!' THEN 0 ELSE 1 END,
           n.updated_at DESC
         LIMIT $3`,
        [userId, likePattern, limit]
      );

      return toolOk({
        query,
        results: res.rows.map((r) => ({
          id: r.id,
          title: r.title || 'Untitled Note',
          notebook: r.notebook_name || 'Unfiled',
          noteType: r.note_type,
          tags: r.tags ?? [],
          snippet: (r.content_md || '').slice(0, 320),
          updatedAt: new Date(r.updated_at).toISOString(),
        })),
      });
    }

    case 'get_note': {
      const parsed = getNoteArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return toolErr(`Invalid arguments: ${parsed.error.issues[0]?.message}`);
      const { noteId } = parsed.data;

      // Enforces both tenant isolation (user_id = $2) and privacy lock (is_private = false).
      const res = await pool.query<{
        id: string;
        title: string;
        notebook_name: string | null;
        note_type: NoteType;
        tags: string[] | null;
        properties: Record<string, string> | null;
        is_pinned: boolean;
        is_archived: boolean;
        content_md: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT n.id, n.title, nb.name AS notebook_name, n.note_type, n.tags, n.properties,
                n.is_pinned, n.is_archived, n.content_md, n.created_at, n.updated_at
         FROM notes n
         LEFT JOIN notebooks nb ON nb.id = n.notebook_id AND nb.user_id = $2
         WHERE n.id = $1
           AND n.user_id = $2
           AND n.is_private = false
         LIMIT 1`,
        [noteId, userId]
      );

      const row = res.rows[0];
      if (!row) {
        return toolErr('Note not found.');
      }

      return toolOk({
        id: row.id,
        title: row.title || 'Untitled Note',
        notebook: row.notebook_name || 'Unfiled',
        noteType: row.note_type,
        tags: row.tags ?? [],
        properties: row.properties ?? {},
        pinned: row.is_pinned,
        archived: row.is_archived,
        content: row.content_md,
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
      });
    }

    case 'list_tasks': {
      const parsed = listTasksArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return toolErr(`Invalid arguments: ${parsed.error.issues[0]?.message}`);
      const { status = 'open', limit = 25 } = parsed.data;

      const conditions = [
        't.user_id = $1',
        'n.user_id = $1',
        'n.is_private = false',
        'n.is_archived = false',
      ];
      if (status === 'open') conditions.push('t.is_done = false');
      if (status === 'done') conditions.push('t.is_done = true');

      const res = await pool.query<{
        id: string;
        note_id: string;
        note_title: string;
        body: string;
        owner: string | null;
        due_date: Date | string | null;
        is_done: boolean;
      }>(
        `SELECT t.id, t.note_id, n.title AS note_title, t.body, t.owner, t.due_date, t.is_done
         FROM tasks t
         JOIN notes n ON n.id = t.note_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY t.is_done ASC, t.due_date ASC NULLS LAST, t.updated_at DESC
         LIMIT $2`,
        [userId, limit]
      );

      return toolOk({
        tasks: res.rows.map((r) => ({
          id: r.id,
          noteId: r.note_id,
          noteTitle: r.note_title || 'Untitled Note',
          body: r.body,
          owner: r.owner,
          dueDate: r.due_date ? String(r.due_date).slice(0, 10) : null,
          done: r.is_done,
        })),
      });
    }

    case 'list_calendar_events': {
      const parsed = listCalendarArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return toolErr(`Invalid arguments: ${parsed.error.issues[0]?.message}`);
      const { fromIso, toIso, limit = 25 } = parsed.data;

      const conditions = ['e.user_id = $1'];
      const params: unknown[] = [userId];
      const addParam = (v: unknown) => {
        params.push(v);
        return `$${params.length}`;
      };

      if (fromIso) {
        const d = new Date(fromIso);
        if (Number.isNaN(d.getTime())) return toolErr('Invalid fromIso timestamp.');
        conditions.push(`e.start_time >= ${addParam(d.toISOString())}`);
      }
      if (toIso) {
        const d = new Date(toIso);
        if (Number.isNaN(d.getTime())) return toolErr('Invalid toIso timestamp.');
        conditions.push(`e.start_time <= ${addParam(d.toISOString())}`);
      }
      const limitPlaceholder = addParam(limit);

      const res = await pool.query<{
        id: string;
        title: string;
        start_time: Date;
        end_time: Date | null;
        location: string | null;
        description: string | null;
        linked_note_id: string | null;
      }>(
        `SELECT e.id,
                e.title,
                e.start_time,
                e.end_time,
                e.location,
                e.description,
                CASE WHEN n.is_private = true THEN NULL ELSE e.linked_note_id END AS linked_note_id
         FROM calendar_events e
         LEFT JOIN notes n ON n.id = e.linked_note_id AND n.user_id = $1
         WHERE ${conditions.join(' AND ')}
         ORDER BY e.start_time ASC
         LIMIT ${limitPlaceholder}`,
        params
      );

      return toolOk({
        events: res.rows.map((r) => ({
          id: r.id,
          title: r.title,
          startTime: new Date(r.start_time).toISOString(),
          endTime: r.end_time ? new Date(r.end_time).toISOString() : null,
          location: r.location,
          description: r.description,
          linkedNoteId: r.linked_note_id,
        })),
      });
    }

    case 'create_note': {
      const parsed = createNoteArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return toolErr(`Invalid arguments: ${parsed.error.issues[0]?.message}`);
      const { title, content = '', notebook, noteType = 'Note', tags = [] } = parsed.data;

      const created = await withTransaction(async (client) => {
        await assertNoteCapacity(client, auth.user);
        const nb = await resolveNotebookByName(client, notebook, userId);
        const res = await client.query<{
          id: string;
          title: string;
          note_type: NoteType;
          tags: string[];
          created_at: Date;
          updated_at: Date;
        }>(
          `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, properties, tags, is_pinned, is_private)
           VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6::text[], false, false)
           RETURNING id, title, note_type, tags, created_at, updated_at`,
          [userId, nb?.id ?? null, title, noteType, content, tags]
        );
        const row = res.rows[0];
        await syncNoteDerivedTables(client, row.id, content, row.title, userId);
        return {
          id: row.id,
          title: row.title,
          notebook: nb?.name ?? 'Unfiled',
          noteType: row.note_type,
          tags: row.tags ?? [],
          createdAt: new Date(row.created_at).toISOString(),
        };
      });

      publishWorkspaceEvent(userId, { resource: 'note', id: created.id });
      return toolOk({ created });
    }

    case 'update_note': {
      const parsed = updateNoteArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return toolErr(`Invalid arguments: ${parsed.error.issues[0]?.message}`);
      const { noteId, title, content, notebook, tags } = parsed.data;
      if (
        title === undefined &&
        content === undefined &&
        notebook === undefined &&
        tags === undefined
      ) {
        return toolErr('Provide at least one field to update (title, content, notebook, or tags).');
      }

      const updated = await withTransaction(async (client) => {
        const existingRes = await client.query<{
          id: string;
          title: string;
          content_md: string;
          notebook_id: string | null;
          tags: string[] | null;
        }>(
          `SELECT id, title, content_md, notebook_id, tags
           FROM notes
           WHERE id = $1 AND user_id = $2 AND is_private = false
           FOR UPDATE`,
          [noteId, userId]
        );
        const existing = existingRes.rows[0];
        if (!existing) return null;

        let nextNotebookId = existing.notebook_id;
        let nextNotebookName: string | undefined;
        if (notebook !== undefined) {
          const nb = await resolveNotebookByName(client, notebook, userId);
          nextNotebookId = nb?.id ?? null;
          nextNotebookName = nb?.name ?? 'Unfiled';
        }

        const nextTitle = title ?? existing.title;
        const nextContent = content ?? existing.content_md;
        const nextTags = tags ?? existing.tags ?? [];

        const res = await client.query<{ id: string; title: string; updated_at: Date }>(
          `UPDATE notes
           SET title = $1,
               content_md = $2,
               notebook_id = $3,
               tags = $4::text[],
               updated_at = now()
           WHERE id = $5 AND user_id = $6 AND is_private = false
           RETURNING id, title, updated_at`,
          [nextTitle, nextContent, nextNotebookId, nextTags, noteId, userId]
        );
        const row = res.rows[0];
        if (!row) return null;

        await syncNoteDerivedTables(client, row.id, nextContent, nextTitle, userId);
        return {
          id: row.id,
          title: row.title,
          ...(nextNotebookName !== undefined ? { notebook: nextNotebookName } : {}),
          tags: nextTags,
          updatedAt: new Date(row.updated_at).toISOString(),
        };
      });

      if (!updated) {
        return toolErr('Note not found.');
      }

      publishWorkspaceEvent(userId, { resource: 'note', id: updated.id });
      return toolOk({ updated });
    }

    default:
      return toolErr(`Unknown tool: ${toolName}`);
  }
}

/**
 * Handle a single MCP JSON-RPC 2.0 message on behalf of an authenticated user.
 * Returns `null` for JSON-RPC notifications (no `id`), which map to HTTP 202.
 */
export async function handleMcpJsonRpc(
  auth: McpAuthContext,
  payload: unknown,
  runner: McpToolRunner = executeMcpTool
): Promise<JsonRpcResponse | null> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid JSON-RPC request object.' },
    };
  }

  const msg = payload as Partial<JsonRpcRequest>;
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const id = hasId ? (msg.id as string | number | null) : null;

  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 message.' },
    };
  }

  // Notifications (no id) never receive a JSON-RPC body.
  if (!hasId) {
    return null;
  }

  const params =
    msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
      ? msg.params
      : {};

  switch (msg.method) {
    case 'initialize': {
      const requestedVersion =
        typeof params.protocolVersion === 'string' ? params.protocolVersion : MCP_PROTOCOL_VERSION;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
        ? requestedVersion
        : MCP_PROTOCOL_VERSION;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'folio-notes',
            version: '1.0.0',
          },
          instructions:
            'Connected to your personal Folio workspace. All tools are strictly scoped to your account and automatically exclude notes marked Private.',
        },
      };
    }

    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };

    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: getMcpToolsForScope(auth.scope),
        },
      };

    case 'tools/call': {
      const name = typeof params.name === 'string' ? params.name.trim() : '';
      const args =
        params.arguments &&
        typeof params.arguments === 'object' &&
        !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      if (!name) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Missing required parameter: name' },
        };
      }
      const toolResult = await runner(auth, name, args);
      return { jsonrpc: '2.0', id, result: toolResult };
    }

    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      };
  }
}
