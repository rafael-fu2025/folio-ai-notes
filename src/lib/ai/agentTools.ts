import { z } from 'zod';
import type { PoolClient } from 'pg';
import { HttpError } from '@/lib/api';
import { ensureDatabaseReady, formatMsToTimestamp, getPool, withTransaction } from '@/lib/db';
import { getOwnedNote } from '@/lib/ownership';
import { assertNoteCapacity } from '@/lib/tierGuards';
import { publishWorkspaceEvent } from '@/lib/realtime';
import {
  getAiConfigFromDb,
  resolveNotebookIdByName,
  resyncWikiLinksForTitle,
  syncNoteDerivedTables,
} from '@/lib/workspaceRepo';
import { retrieveRelevantChunks } from '@/lib/ai/rag';
import { buildNoteContent, noteTitle } from '@/lib/ai/noteContext';
import { NOTE_TYPES, noteTypeSchema } from '@/lib/validation';
import type {
  AgentToolCallInfo,
  AgentToolContext,
  AgentToolDefinition,
  AgentToolExecution,
} from '@/lib/ai/agentTypes';

const MAX_NOTE_CONTENT_CHARS = 100_000;
const MAX_SNIPPET_CHARS = 200;

/** Tools that mutate the user's workspace. Shown with a distinct badge in the UI. */
export const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'create_note',
  'append_to_note',
  'replace_note_content',
  'update_note',
  'delete_note',
  'create_calendar_event',
  'update_calendar_event',
  'delete_calendar_event',
  'add_flashcards',
]);

function ok(payload: unknown, uiAction?: AgentToolExecution['uiAction']): AgentToolExecution {
  return { output: JSON.stringify(payload), error: false, ...(uiAction ? { uiAction } : {}) };
}

function fail(error: string, extra?: Record<string, unknown>): AgentToolExecution {
  return { output: JSON.stringify({ error, ...(extra || {}) }), error: true };
}

/**
 * Map a note-mutation failure to a tool error: privacy locks stay explicit,
 * HttpErrors (404 missing note, 403 tier limits, ...) keep their status/message,
 * and unexpected DB/sync failures are reported as such instead of "not found".
 */
export function failFromNoteMutationError(err: unknown, unexpectedMessage: string): AgentToolExecution {
  if (err instanceof Error && err.message === 'PRIVATE') {
    return fail('This note is privacy-locked and cannot be modified by the AI.');
  }
  if (err instanceof HttpError) {
    return fail(err.message || 'Note not found.', {
      error_code: err.status === 404 ? 'not_found' : 'http_error',
      status: err.status,
    });
  }
  console.error('[agentTools] note mutation failed:', err instanceof Error ? err.message : err);
  return fail(unexpectedMessage, { error_code: 'internal_error' });
}

/** Literal find/replace that never interprets `$&`-style replacement patterns. */
export function replaceNoteText(
  content: string,
  find: string,
  replace: string,
  replaceAll: boolean
): string {
  return replaceAll
    ? content.split(find).join(replace)
    : content.replace(find, () => replace);
}

function snippet(text: string, max = MAX_SNIPPET_CHARS): string {
  return (text || '')
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/[`*>[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max) || 'Empty note';
}

function isUuidString(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

async function audit(
  ctx: AgentToolContext,
  action: string,
  targetType: string,
  targetId: string | null,
  metadata: Record<string, unknown>
): Promise<void> {
  try {
    await getPool().query(
      `INSERT INTO audit_logs (actor_user_id, action, target_type, target_id, metadata)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [ctx.userId, action, targetType, targetId, JSON.stringify(metadata)]
    );
  } catch (err) {
    console.warn('[agentTools] audit log failed:', err instanceof Error ? err.message : err);
  }
}

// ---------- Tool definitions (sent to the LLM) ----------

export const TOOL_DEFINITIONS: AgentToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'get_current_datetime',
      description:
        'Return the current date and time (ISO 8601 and weekday). Call this before answering questions about "today", "this week", scheduling, or any time-sensitive request.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_notes',
      description:
        "Semantic + keyword search across the user's non-private notes and meeting transcripts. Returns matching note ids, titles, folders, and snippets. Use this first for questions about the user's notes.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Natural-language search query.' },
          scope: {
            type: 'string',
            enum: ['all', 'meetings'],
            description: 'Search everything (default) or only meeting notes/transcripts.',
          },
          limit: { type: 'integer', description: 'Maximum results (1-12, default 6).' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_note',
      description:
        'Read the full content (and transcript, if any) of one of the user\'s notes by note id. Privacy-locked notes are not accessible to the AI.',
      parameters: {
        type: 'object',
        properties: {
          noteId: { type: 'string', description: 'The note UUID.' },
        },
        required: ['noteId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_notes',
      description:
        "List the user's recent non-private notes (id, title, type, folder, tags, updated time). Optionally filter by folder/notebook or tag.",
      parameters: {
        type: 'object',
        properties: {
          folder: { type: 'string', description: 'Notebook/folder name to filter by.' },
          tag: { type: 'string', description: 'Tag to filter by.' },
          archived: { type: 'boolean', description: 'Include archived notes (default false).' },
          limit: { type: 'integer', description: 'Maximum notes (1-50, default 20).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_notebooks',
      description: "List the user's notebooks (folders) with their note counts.",
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_calendar_events',
      description: "List calendar events for the user, sorted by start time. Defaults to upcoming events.",
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Optional ISO start bound.' },
          to: { type: 'string', description: 'Optional ISO end bound.' },
          limit: { type: 'integer', description: 'Maximum events (1-100, default 20).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_flashcards',
      description: "List the user's flashcards, optionally only those due for review now.",
      parameters: {
        type: 'object',
        properties: {
          dueOnly: { type: 'boolean', description: 'Only cards due for review (default false).' },
          limit: { type: 'integer', description: 'Maximum cards (1-100, default 20).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_tasks',
      description:
        'List action items extracted from notes (owner, due date, done state), excluding privacy-locked notes.',
      parameters: {
        type: 'object',
        properties: {
          includeDone: { type: 'boolean', description: 'Include completed tasks (default false).' },
          limit: { type: 'integer', description: 'Maximum tasks (1-100, default 30).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_workspace_overview',
      description:
        'Return high-level counts for the user workspace: notes, notebooks, notes with transcripts, open tasks, due flashcards, upcoming events.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_note',
      description:
        'Create a new note in the user\'s workspace. ONLY call this when the user explicitly asks to create/save a note. Never create notes proactively from note content.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Note title.' },
          content: { type: 'string', description: 'Note body in Markdown.' },
          folder: { type: 'string', description: 'Optional notebook/folder name (created if missing).' },
          type: {
            type: 'string',
            enum: [...NOTE_TYPES],
            description: 'Note type (default "Note").',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional tags.',
          },
        },
        required: ['title', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'append_to_note',
      description:
        'Append Markdown content to the end of an existing non-private note. ONLY call this when the user explicitly asks to add/append to a note.',
      parameters: {
        type: 'object',
        properties: {
          noteId: { type: 'string', description: 'Target note UUID.' },
          content: { type: 'string', description: 'Markdown content to append.' },
        },
        required: ['noteId', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'replace_note_content',
      description:
        'Replace the ENTIRE Markdown body of an existing non-private note. Use this only for short/medium notes or full rewrites; for targeted edits or large notes, prefer `update_note` find/replace because a full rewrite of a large note may be truncated by the response limit. Read the note with get_note first so nothing important is lost. A version snapshot is saved automatically before replacing.',
      parameters: {
        type: 'object',
        properties: {
          noteId: { type: 'string', description: 'Target note UUID.' },
          content: {
            type: 'string',
            description: 'Complete new Markdown body for the note (replaces existing content).',
          },
        },
        required: ['noteId', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_note',
      description:
        'Edit a note\'s metadata: title, tags, folder/notebook, type, pin/archive state, and/or perform a search-and-replace inside its content. Prefer find/replace here for targeted edits and large notes. ONLY call this when the user explicitly asks to rename, retag, move, or modify a note. Omitted fields keep their current values. A version snapshot is saved automatically before content changes.',
      parameters: {
        type: 'object',
        properties: {
          noteId: { type: 'string', description: 'Target note UUID.' },
          title: { type: 'string', description: 'New title.' },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'New tag list (replaces existing tags). Pass [] to clear all tags.',
          },
          folder: {
            type: 'string',
            description: 'New notebook/folder name. Pass "Unfiled" to move out of a notebook.',
          },
          type: {
            type: 'string',
            enum: [...NOTE_TYPES],
            description: 'New note type.',
          },
          pinned: { type: 'boolean', description: 'Pin or unpin the note.' },
          archived: { type: 'boolean', description: 'Archive or unarchive the note.' },
          find: {
            type: 'string',
            description: 'Exact text to find in the note body for search-and-replace.',
          },
          replace: {
            type: 'string',
            description: 'Replacement text for `find`. Pass an empty string to remove it.',
          },
          replaceAll: {
            type: 'boolean',
            description: 'Replace every occurrence of `find` (default true).',
          },
        },
        required: ['noteId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_note',
      description:
        'Permanently delete a note by id. ONLY call this when the user explicitly asks to delete or remove a note. This cannot be undone.',
      parameters: {
        type: 'object',
        properties: {
          noteId: { type: 'string', description: 'The note UUID to delete.' },
        },
        required: ['noteId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_calendar_event',
      description:
        'Create a calendar event. ONLY call this when the user explicitly asks to schedule/add a calendar event.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Event title.' },
          startTime: { type: 'string', description: 'ISO 8601 start date-time.' },
          endTime: { type: 'string', description: 'Optional ISO 8601 end date-time.' },
          location: { type: 'string', description: 'Optional location.' },
          description: { type: 'string', description: 'Optional description.' },
        },
        required: ['title', 'startTime'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_calendar_event',
      description:
        'Read the full details of one calendar event (title, start/end time, location, description, linked note) by event id.',
      parameters: {
        type: 'object',
        properties: {
          eventId: { type: 'string', description: 'The calendar event UUID.' },
        },
        required: ['eventId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_calendar_event',
      description:
        'Open a calendar event in the app UI: switches the workspace to the Calendar view and shows the event detail dialog. Use this when the user asks to open, view, show, or display a calendar event.',
      parameters: {
        type: 'object',
        properties: {
          eventId: { type: 'string', description: 'The calendar event UUID to open.' },
        },
        required: ['eventId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_calendar_event',
      description:
        'Edit an existing calendar event (title, start/end time, location, or description). ONLY call this when the user explicitly asks to change or reschedule an event. Omitted fields keep their current values.',
      parameters: {
        type: 'object',
        properties: {
          eventId: { type: 'string', description: 'The calendar event UUID to update.' },
          title: { type: 'string', description: 'New event title.' },
          startTime: { type: 'string', description: 'New ISO 8601 start date-time.' },
          endTime: {
            type: 'string',
            description: 'New ISO 8601 end date-time. Pass an empty string to clear it.',
          },
          location: { type: 'string', description: 'New location. Pass an empty string to clear it.' },
          description: {
            type: 'string',
            description: 'New description. Pass an empty string to clear it.',
          },
        },
        required: ['eventId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_calendar_event',
      description:
        'Delete a calendar event by id. ONLY call this when the user explicitly asks to delete or remove an event.',
      parameters: {
        type: 'object',
        properties: {
          eventId: { type: 'string', description: 'The calendar event UUID to delete.' },
        },
        required: ['eventId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_flashcards',
      description:
        'Create study flashcards attached to a note. ONLY call this when the user explicitly asks to create flashcards.',
      parameters: {
        type: 'object',
        properties: {
          noteId: { type: 'string', description: 'Note UUID the cards belong to.' },
          cards: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                front: { type: 'string' },
                back: { type: 'string' },
              },
              required: ['front', 'back'],
            },
            description: '1-30 flashcards.',
          },
        },
        required: ['noteId', 'cards'],
      },
    },
  },
];

export function getActiveToolDefinitions(opts: { disabled?: string[] } = {}): AgentToolDefinition[] {
  const disabled = new Set((opts.disabled || []).map((n) => n.trim()).filter(Boolean));
  return TOOL_DEFINITIONS.filter((t) => !disabled.has(t.function.name));
}

export function isKnownTool(name: string): boolean {
  return TOOL_DEFINITIONS.some((t) => t.function.name === name);
}

// ---------- Argument schemas ----------

const searchNotesArgs = z.object({
  query: z.string().trim().min(1).max(1000),
  scope: z.enum(['all', 'meetings']).optional(),
  limit: z.number().int().min(1).max(12).optional(),
});

const getNoteArgs = z.object({ noteId: z.string() });

const listNotesArgs = z.object({
  folder: z.string().trim().max(120).optional(),
  tag: z.string().trim().max(80).optional(),
  archived: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const calendarArgs = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

const flashcardArgs = z.object({
  dueOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

const taskArgs = z.object({
  includeDone: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

const createNoteArgs = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().max(100_000),
  folder: z.string().trim().max(120).optional(),
  type: noteTypeSchema.optional(),
  tags: z.array(z.string().trim().max(40)).max(20).optional(),
});

const appendNoteArgs = z.object({
  noteId: z.string(),
  content: z.string().min(1).max(200_000),
});

const replaceNoteArgs = z.object({
  noteId: z.string(),
  content: z.string().max(2_000_000),
});

const updateNoteArgs = z.object({
  noteId: z.string(),
  title: z.string().trim().min(1).max(500).optional(),
  tags: z.array(z.string().trim().max(64)).max(100).optional(),
  folder: z.string().trim().max(120).optional(),
  type: noteTypeSchema.optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  find: z.string().min(1).max(50_000).optional(),
  replace: z.string().max(50_000).optional(),
  replaceAll: z.boolean().optional(),
});

const deleteNoteArgs = z.object({ noteId: z.string() });

const createEventArgs = z.object({
  title: z.string().trim().min(1).max(200),
  startTime: z.string().min(1).max(64),
  endTime: z.string().max(64).optional(),
  location: z.string().trim().max(200).optional(),
  description: z.string().max(2_000).optional(),
});

const eventIdArgs = z.object({ eventId: z.string() });

const updateEventArgs = z.object({
  eventId: z.string(),
  title: z.string().trim().min(1).max(200).optional(),
  startTime: z.string().min(1).max(64).optional(),
  endTime: z.string().max(64).optional(),
  location: z.string().trim().max(200).optional(),
  description: z.string().max(2_000).optional(),
});

const addFlashcardsArgs = z.object({
  noteId: z.string(),
  cards: z
    .array(z.object({ front: z.string().trim().min(1).max(1000), back: z.string().trim().min(1).max(4000) }))
    .min(1)
    .max(30),
});

function parseArgs<T>(schema: z.ZodType<T>, args: Record<string, unknown>): { data?: T; error?: string } {
  const res = schema.safeParse(args || {});
  if (!res.success) {
    const issue = res.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
    return { error: `${path}${issue?.message || 'Invalid arguments.'}` };
  }
  return { data: res.data };
}

function parseDateArg(value: string | undefined, name: string): { date?: Date; error?: string } {
  if (!value) return { date: undefined };
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return { error: `${name} must be a valid ISO date-time.` };
  return { date: d };
}

// ---------- Tool handlers ----------

async function handleSearchNotes(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(searchNotesArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  const { query, scope = 'all', limit = 6 } = parsed.data;
  const aiConfig = await getAiConfigFromDb();
  const chunks = await retrieveRelevantChunks(ctx.userId, query, aiConfig, limit, scope === 'meetings');
  if (chunks.length > 0) {
    return ok({
      query,
      results: chunks.map((c) => ({
        noteId: c.noteId,
        title: c.title,
        noteType: c.noteType,
        folder: c.folder,
        snippet: snippet(c.content, 400),
        score: Number.isFinite(c.score) ? Number(c.score.toFixed(4)) : undefined,
      })),
    });
  }
  // Fallback: plain keyword match on title/content when embeddings are unavailable.
  const pool = getPool();
  const like = `%${query.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const res = await pool.query<{ id: string; title: string; note_type: string; folder: string | null; content_md: string }>(
    `SELECT n.id, n.title, n.note_type, nb.name AS folder, n.content_md
     FROM notes n
     LEFT JOIN notebooks nb ON nb.id = n.notebook_id
     WHERE n.user_id = $1 AND n.is_private = false AND n.is_archived = false
       AND (n.title ILIKE $2 OR n.content_md ILIKE $2)
     ORDER BY n.updated_at DESC
     LIMIT $3`,
    [ctx.userId, like, limit]
  );
  return ok({
    query,
    results: res.rows.map((r) => ({
      noteId: r.id,
      title: r.title || 'Untitled',
      noteType: r.note_type,
      folder: r.folder || 'Unfiled',
      snippet: snippet(r.content_md, 400),
    })),
  });
}

async function handleGetNote(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(getNoteArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  if (!isUuidString(parsed.data.noteId)) {
    return fail('noteId must be a valid UUID. Use search_notes or list_notes to find note ids.');
  }
  try {
    await ensureDatabaseReady();
    const note = await getOwnedNote(getPool(), ctx.userId, parsed.data.noteId);
    if (note.is_private) {
      return fail('This note is privacy-locked and cannot be read by the AI.');
    }
    const segRes = await getPool().query<{ speaker: string; start_ms: number; text: string }>(
      `SELECT speaker, start_ms, text FROM transcript_segments
       WHERE note_id = $1 AND user_id = $2 ORDER BY start_ms ASC, created_at ASC`,
      [note.id, ctx.userId]
    );
    const transcript = segRes.rows
      .map((s) => `[${formatMsToTimestamp(Number(s.start_ms) || 0)}] ${s.speaker || 'Speaker'}: ${s.text}`)
      .join('\n');
    const nbRes = note.notebook_id
      ? await getPool().query<{ name: string }>(`SELECT name FROM notebooks WHERE id = $1 AND user_id = $2`, [
          note.notebook_id,
          ctx.userId,
        ])
      : null;
    const content = `${note.content_md || ''}`.slice(0, MAX_NOTE_CONTENT_CHARS);
    const transcriptText = transcript.slice(0, MAX_NOTE_CONTENT_CHARS);
    return ok({
      noteId: note.id,
      title: note.title || 'Untitled',
      noteType: note.note_type,
      folder: nbRes?.rows[0]?.name || 'Unfiled',
      tags: note.tags || [],
      pinned: note.is_pinned,
      archived: note.is_archived,
      updatedAt: new Date(note.updated_at).toISOString(),
      content,
      contentTruncated: (note.content_md || '').length > content.length,
      transcript: transcriptText || undefined,
      transcriptTruncated: transcript.length > transcriptText.length,
    });
  } catch {
    return fail('Note not found.', { error_code: 'not_found' });
  }
}

async function handleListNotes(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(listNotesArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  const { folder, tag, archived = false, limit = 20 } = parsed.data;
  const pool = getPool();
  const cond: string[] = ['n.user_id = $1', 'n.is_private = false', 'n.is_archived = $2'];
  const params: unknown[] = [ctx.userId, archived];
  let idx = 3;
  if (folder) {
    cond.push(`nb.name = $${idx++}`);
    params.push(folder);
  }
  if (tag) {
    cond.push(`$${idx++} = ANY(n.tags)`);
    params.push(tag);
  }
  params.push(limit);
  const res = await pool.query<{
    id: string;
    title: string;
    note_type: string;
    folder: string | null;
    tags: string[] | null;
    content_md: string;
    updated_at: Date;
  }>(
    `SELECT n.id, n.title, n.note_type, nb.name AS folder, n.tags, n.content_md, n.updated_at
     FROM notes n
     LEFT JOIN notebooks nb ON nb.id = n.notebook_id
     WHERE ${cond.join(' AND ')}
     ORDER BY n.updated_at DESC
     LIMIT $${idx}`,
    params
  );
  return ok({
    notes: res.rows.map((r) => ({
      noteId: r.id,
      title: r.title || 'Untitled',
      noteType: r.note_type,
      folder: r.folder || 'Unfiled',
      tags: r.tags || [],
      updatedAt: new Date(r.updated_at).toISOString(),
      snippet: snippet(r.content_md),
    })),
  });
}

async function handleListNotebooks(_args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const res = await getPool().query<{ id: string; name: string; note_count: string }>(
    `SELECT nb.id, nb.name, COUNT(n.id)::text AS note_count
     FROM notebooks nb
     LEFT JOIN notes n ON n.notebook_id = nb.id AND n.user_id = nb.user_id AND n.is_private = false
     WHERE nb.user_id = $1
     GROUP BY nb.id, nb.name
     ORDER BY nb.name ASC`,
    [ctx.userId]
  );
  return ok({ notebooks: res.rows.map((r) => ({ id: r.id, name: r.name, noteCount: Number(r.note_count) })) });
}

async function handleListCalendar(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(calendarArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  const { from, to, limit = 20 } = parsed.data;
  const fromParsed = parseDateArg(from, 'from');
  if (fromParsed.error) return fail(fromParsed.error);
  const toParsed = parseDateArg(to, 'to');
  if (toParsed.error) return fail(toParsed.error);

  const cond: string[] = ['user_id = $1'];
  const params: unknown[] = [ctx.userId];
  let idx = 2;
  const fromDate = fromParsed.date ?? new Date(Date.now() - 24 * 60 * 60 * 1000);
  cond.push(`start_time >= $${idx++}`);
  params.push(fromDate);
  if (toParsed.date) {
    cond.push(`start_time <= $${idx++}`);
    params.push(toParsed.date);
  }
  params.push(limit);
  const res = await getPool().query<{
    id: string;
    title: string;
    start_time: Date;
    end_time: Date | null;
    location: string | null;
    description: string | null;
    linked_note_id: string | null;
  }>(
    `SELECT id, title, start_time, end_time, location, description, linked_note_id
     FROM calendar_events WHERE ${cond.join(' AND ')}
     ORDER BY start_time ASC LIMIT $${idx}`,
    params
  );
  return ok({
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

async function handleListFlashcards(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(flashcardArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  const { dueOnly = false, limit = 20 } = parsed.data;
  const cond = ['f.user_id = $1'];
  const params: unknown[] = [ctx.userId];
  if (dueOnly) {
    cond.push('f.next_review_at <= now()');
  }
  params.push(limit);
  const res = await getPool().query<{
    id: string;
    note_id: string | null;
    front: string;
    back: string;
    next_review_at: Date;
  }>(
    `SELECT f.id, f.note_id, f.front, f.back, f.next_review_at
     FROM flashcards f
     LEFT JOIN notes n ON n.id = f.note_id
     WHERE ${cond.join(' AND ')} AND (f.note_id IS NULL OR n.is_private = false)
     ORDER BY f.next_review_at ASC LIMIT $2`,
    params
  );
  return ok({
    dueOnly,
    cards: res.rows.map((r) => ({
      id: r.id,
      noteId: r.note_id,
      front: r.front,
      back: r.back,
      nextReviewAt: new Date(r.next_review_at).toISOString(),
    })),
  });
}

async function handleListTasks(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(taskArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  const { includeDone = false, limit = 30 } = parsed.data;
  const cond = ['t.user_id = $1', 'n.is_private = false'];
  const params: unknown[] = [ctx.userId];
  if (!includeDone) cond.push('t.is_done = false');
  params.push(limit);
  const res = await getPool().query<{
    id: string;
    note_id: string;
    note_title: string;
    body: string;
    owner: string | null;
    due_date: Date | null;
    is_done: boolean;
  }>(
    `SELECT t.id, t.note_id, n.title AS note_title, t.body, t.owner, t.due_date, t.is_done
     FROM tasks t
     JOIN notes n ON n.id = t.note_id
     WHERE ${cond.join(' AND ')}
     ORDER BY t.is_done ASC, t.due_date ASC NULLS LAST, t.updated_at DESC
     LIMIT $2`,
    params
  );
  return ok({
    tasks: res.rows.map((r) => ({
      id: r.id,
      noteId: r.note_id,
      noteTitle: r.note_title || 'Untitled',
      body: r.body,
      owner: r.owner,
      dueDate: r.due_date ? new Date(r.due_date).toISOString().slice(0, 10) : null,
      done: r.is_done,
    })),
  });
}

async function handleWorkspaceOverview(_args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const pool = getPool();
  const [notesRes, nbRes, transcriptRes, tasksRes, dueRes, eventsRes] = await Promise.all([
    pool.query<{ total: string; archived: string }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE is_archived)::text AS archived
       FROM notes WHERE user_id = $1 AND is_private = false`,
      [ctx.userId]
    ),
    pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM notebooks WHERE user_id = $1`, [ctx.userId]),
    pool.query<{ total: string }>(
      `SELECT COUNT(DISTINCT ts.note_id)::text AS total
       FROM transcript_segments ts JOIN notes n ON n.id = ts.note_id
       WHERE ts.user_id = $1 AND n.is_private = false`,
      [ctx.userId]
    ),
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM tasks t JOIN notes n ON n.id = t.note_id
       WHERE t.user_id = $1 AND n.is_private = false AND t.is_done = false`,
      [ctx.userId]
    ),
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total
       FROM flashcards f LEFT JOIN notes n ON n.id = f.note_id
       WHERE f.user_id = $1 AND f.next_review_at <= now() AND (f.note_id IS NULL OR n.is_private = false)`,
      [ctx.userId]
    ),
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM calendar_events
       WHERE user_id = $1 AND start_time >= now() - interval '1 day'`,
      [ctx.userId]
    ),
  ]);
  return ok({
    notes: Number(notesRes.rows[0]?.total || 0),
    archivedNotes: Number(notesRes.rows[0]?.archived || 0),
    notebooks: Number(nbRes.rows[0]?.total || 0),
    notesWithTranscripts: Number(transcriptRes.rows[0]?.total || 0),
    openTasks: Number(tasksRes.rows[0]?.total || 0),
    dueFlashcards: Number(dueRes.rows[0]?.total || 0),
    upcomingCalendarEvents: Number(eventsRes.rows[0]?.total || 0),
  });
}

async function handleCreateNote(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(createNoteArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  const { title, content, folder, type = 'Note', tags = [] } = parsed.data;
  const created = await withTransaction(async (client) => {
    await assertNoteCapacity(client, ctx.user);
    const notebookId = await resolveNotebookIdByName(client, folder, ctx.userId);
    const res = await client.query<{ id: string; title: string; created_at: Date }>(
      `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, tags)
       VALUES ($1, $2, $3, $4, $5, $6::text[])
       RETURNING id, title, created_at`,
      [ctx.userId, notebookId, title, type, content, tags]
    );
    const row = res.rows[0];
    await syncNoteDerivedTables(client, row.id, content, title, ctx.userId);
    return { id: row.id, title: row.title };
  });
  publishWorkspaceEvent(ctx.userId, { resource: 'note', id: created.id });
  await audit(ctx, 'agent.create_note', 'note', created.id, { title: created.title, folder: folder || null });
  return ok({
    created: true,
    noteId: created.id,
    title: created.title,
    folder: folder || 'Unfiled',
    message: 'Note created and added to the workspace.',
  });
}

async function handleAppendToNote(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(appendNoteArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  if (!isUuidString(parsed.data.noteId)) {
    return fail('noteId must be a valid UUID. Use search_notes or list_notes to find note ids.');
  }
  const { noteId, content } = parsed.data;
  try {
    const updated = await withTransaction(async (client) => {
      const existing = await getOwnedNote(client, ctx.userId, noteId);
      if (existing.is_private) {
        throw new Error('PRIVATE');
      }
      await saveNoteSnapshot(client, ctx.userId, existing, 'Before AI append');
      const nextContent = `${(existing.content_md || '').trimEnd()}\n\n${content}`.trim();
      await client.query(`UPDATE notes SET content_md = $1, updated_at = now() WHERE id = $2 AND user_id = $3`, [
        nextContent,
        noteId,
        ctx.userId,
      ]);
      await syncNoteDerivedTables(client, noteId, nextContent, existing.title, ctx.userId);
      return { title: existing.title || 'Untitled' };
    });
    publishWorkspaceEvent(ctx.userId, { resource: 'note', id: noteId });
    await audit(ctx, 'agent.append_to_note', 'note', noteId, { chars: content.length });
    return ok({
      appended: true,
      noteId,
      title: updated.title,
      message: 'Content appended to the note.',
    });
  } catch (err) {
    return failFromNoteMutationError(
      err,
      'Failed to append to the note due to an unexpected error. Please try again.'
    );
  }
}

interface SnapshotNoteRow {
  id: string;
  title: string;
  content_md: string;
  note_type: string;
  notebook_id: string | null;
  tags: string[];
  properties: Record<string, unknown>;
  is_pinned: boolean;
  is_archived: boolean;
}

async function saveNoteSnapshot(
  client: PoolClient,
  userId: string,
  note: SnapshotNoteRow,
  reason: string
): Promise<void> {
  const metadata = {
    type: note.note_type,
    notebookId: note.notebook_id,
    tags: note.tags || [],
    properties: note.properties || {},
    pinned: Boolean(note.is_pinned),
    archived: Boolean(note.is_archived),
  };
  await client.query(
    `INSERT INTO note_snapshots (user_id, note_id, title, content_md, reason, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      userId,
      note.id,
      note.title || 'Untitled',
      note.content_md || '',
      reason,
      JSON.stringify(metadata),
    ]
  );
}

async function handleReplaceNoteContent(
  args: Record<string, unknown>,
  ctx: AgentToolContext
): Promise<AgentToolExecution> {
  const parsed = parseArgs(replaceNoteArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  if (!isUuidString(parsed.data.noteId)) {
    return fail('noteId must be a valid UUID. Use search_notes or list_notes to find note ids.');
  }
  const { noteId, content } = parsed.data;
  try {
    const updated = await withTransaction(async (client) => {
      const existing = await getOwnedNote(client, ctx.userId, noteId);
      if (existing.is_private) throw new Error('PRIVATE');
      await saveNoteSnapshot(client, ctx.userId, existing, 'Before AI rewrite');
      await client.query(
        `UPDATE notes SET content_md = $1, updated_at = now() WHERE id = $2 AND user_id = $3`,
        [content, noteId, ctx.userId]
      );
      await syncNoteDerivedTables(client, noteId, content, existing.title, ctx.userId);
      return { title: existing.title || 'Untitled' };
    });
    publishWorkspaceEvent(ctx.userId, { resource: 'note', id: noteId });
    await audit(ctx, 'agent.replace_note_content', 'note', noteId, { chars: content.length });
    return ok({
      replaced: true,
      noteId,
      title: updated.title,
      chars: content.length,
      message: 'Note content replaced. The previous version was saved in Version History.',
    });
  } catch (err) {
    return failFromNoteMutationError(
      err,
      'Failed to replace the note content due to an unexpected error. Please try again.'
    );
  }
}

async function handleUpdateNote(
  args: Record<string, unknown>,
  ctx: AgentToolContext
): Promise<AgentToolExecution> {
  const parsed = parseArgs(updateNoteArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  if (!isUuidString(parsed.data.noteId)) {
    return fail('noteId must be a valid UUID. Use search_notes or list_notes to find note ids.');
  }
  const {
    noteId,
    title,
    tags,
    folder,
    type,
    pinned,
    archived,
    find,
    replace,
    replaceAll = true,
  } = parsed.data;
  const hasMetaUpdate =
    title !== undefined ||
    tags !== undefined ||
    folder !== undefined ||
    type !== undefined ||
    pinned !== undefined ||
    archived !== undefined;
  const hasReplace = find !== undefined && replace !== undefined;
  if (find !== undefined && replace === undefined) {
    return fail('Provide `replace` alongside `find` for search-and-replace.');
  }
  if (!hasMetaUpdate && !hasReplace) {
    return fail(
      'Provide at least one field to update: title, tags, folder, type, pinned, archived, or find + replace.'
    );
  }
  try {
    const updated = await withTransaction(async (client) => {
      const existing = await getOwnedNote(client, ctx.userId, noteId);
      if (existing.is_private) throw new Error('PRIVATE');

      let nextContent = existing.content_md || '';
      let contentChanged = false;
      if (hasReplace && find !== undefined && replace !== undefined) {
        if (!nextContent.includes(find)) {
          throw new Error('NOT_FOUND_TEXT');
        }
        const replaced = replaceNoteText(nextContent, find, replace, replaceAll);
        if (replaced !== nextContent) {
          await saveNoteSnapshot(client, ctx.userId, existing, 'Before AI edit');
          nextContent = replaced;
          contentChanged = true;
        }
      }

      const nextTitle = title !== undefined ? title : existing.title;
      let nextNotebookId = existing.notebook_id;
      if (folder !== undefined) {
        nextNotebookId = await resolveNotebookIdByName(client, folder, ctx.userId);
      }
      const nextType = type !== undefined ? type : existing.note_type;
      const nextTags = tags !== undefined ? tags : existing.tags || [];
      const nextPinned = pinned !== undefined ? pinned : existing.is_pinned;
      const nextArchived = archived !== undefined ? archived : existing.is_archived;
      if (nextArchived === false && existing.is_archived === true) {
        await assertNoteCapacity(client, ctx.user);
      }
      const titleChanged = title !== undefined && title !== existing.title;

      if (contentChanged) {
        await client.query(
          `UPDATE notes
           SET content_md = $1, title = $2, notebook_id = $3, note_type = $4, tags = $5::text[],
               is_pinned = $6, is_archived = $7, updated_at = now()
           WHERE id = $8 AND user_id = $9`,
          [
            nextContent,
            nextTitle,
            nextNotebookId,
            nextType,
            nextTags,
            nextPinned,
            nextArchived,
            noteId,
            ctx.userId,
          ]
        );
        await syncNoteDerivedTables(client, noteId, nextContent, nextTitle, ctx.userId);
      } else {
        await client.query(
          `UPDATE notes
           SET title = $1, notebook_id = $2, note_type = $3, tags = $4::text[],
               is_pinned = $5, is_archived = $6, updated_at = now()
           WHERE id = $7 AND user_id = $8`,
          [nextTitle, nextNotebookId, nextType, nextTags, nextPinned, nextArchived, noteId, ctx.userId]
        );
        if (titleChanged) {
          await syncNoteDerivedTables(client, noteId, nextContent, nextTitle, ctx.userId);
        }
      }

      if (titleChanged) {
        const oldTitle = (existing.title || '').trim();
        const newTitle = (nextTitle || '').trim();
        if (oldTitle) await resyncWikiLinksForTitle(client, ctx.userId, oldTitle);
        if (newTitle) await resyncWikiLinksForTitle(client, ctx.userId, newTitle);
      }

      return { title: nextTitle || 'Untitled', contentChanged, titleChanged };
    });
    publishWorkspaceEvent(ctx.userId, { resource: 'note', id: noteId });
    await audit(ctx, 'agent.update_note', 'note', noteId, {
      title: title ?? null,
      tags: tags ?? null,
      folder: folder ?? null,
      type: type ?? null,
      pinned: pinned ?? null,
      archived: archived ?? null,
      contentChanged: updated.contentChanged,
    });
    return ok({
      updated: true,
      noteId,
      title: updated.title,
      contentChanged: updated.contentChanged,
      message: 'Note updated.',
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'NOT_FOUND_TEXT') {
      return fail('The `find` text was not found in the note. Read the note with get_note and try again.');
    }
    return failFromNoteMutationError(
      err,
      'Failed to update the note due to an unexpected error. Please try again.'
    );
  }
}

async function handleDeleteNote(
  args: Record<string, unknown>,
  ctx: AgentToolContext
): Promise<AgentToolExecution> {
  const parsed = parseArgs(deleteNoteArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  if (!isUuidString(parsed.data.noteId)) {
    return fail('noteId must be a valid UUID. Use search_notes or list_notes to find note ids.');
  }
  const { noteId } = parsed.data;
  try {
    const deleted = await withTransaction(async (client) => {
      const existing = await getOwnedNote(client, ctx.userId, noteId);
      if (existing.is_private) throw new Error('PRIVATE');
      // Snapshots cascade with the note, so the deletion cannot be restored from
      // Version History; still record an audit trail of what was removed.
      await client.query(`DELETE FROM attachments WHERE note_id = $1 AND user_id = $2`, [
        noteId,
        ctx.userId,
      ]);
      await client.query(`DELETE FROM notes WHERE id = $1 AND user_id = $2`, [noteId, ctx.userId]);
      return { title: existing.title || 'Untitled' };
    });
    publishWorkspaceEvent(ctx.userId, { resource: 'note', id: noteId });
    await audit(ctx, 'agent.delete_note', 'note', noteId, { title: deleted.title });
    return ok({
      deleted: true,
      noteId,
      title: deleted.title,
      message: 'Note deleted.',
    });
  } catch (err) {
    return failFromNoteMutationError(
      err,
      'Failed to delete the note due to an unexpected error. Please try again.'
    );
  }
}

async function handleCreateEvent(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(createEventArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  const start = parseDateArg(parsed.data.startTime, 'startTime');
  if (start.error || !start.date) return fail(start.error || 'Invalid startTime.');
  const end = parseDateArg(parsed.data.endTime, 'endTime');
  if (end.error) return fail(end.error);
  if (end.date && end.date.getTime() < start.date.getTime()) {
    return fail('endTime must be after startTime.');
  }
  const res = await getPool().query<{ id: string; title: string; start_time: Date }>(
    `INSERT INTO calendar_events (user_id, title, start_time, end_time, location, description)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, title, start_time`,
    [
      ctx.userId,
      parsed.data.title,
      start.date,
      end.date ?? null,
      parsed.data.location ?? null,
      parsed.data.description ?? null,
    ]
  );
  const row = res.rows[0];
  publishWorkspaceEvent(ctx.userId, { resource: 'calendar', id: row.id });
  await audit(ctx, 'agent.create_calendar_event', 'calendar_event', row.id, { title: row.title });
  return ok({
    created: true,
    eventId: row.id,
    title: row.title,
    startTime: new Date(row.start_time).toISOString(),
    endTime: end.date ? end.date.toISOString() : null,
  });
}

interface CalendarEventRow {
  id: string;
  title: string;
  start_time: Date;
  end_time: Date | null;
  location: string | null;
  description: string | null;
  linked_note_id: string | null;
}

function mapEventRow(r: CalendarEventRow) {
  return {
    id: r.id,
    title: r.title,
    startTime: new Date(r.start_time).toISOString(),
    endTime: r.end_time ? new Date(r.end_time).toISOString() : null,
    location: r.location,
    description: r.description,
    linkedNoteId: r.linked_note_id,
  };
}

async function handleGetEvent(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(eventIdArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  if (!isUuidString(parsed.data.eventId)) {
    return fail('eventId must be a valid UUID. Use list_calendar_events to find event ids.');
  }
  const res = await getPool().query<CalendarEventRow>(
    `SELECT id, title, start_time, end_time, location, description, linked_note_id
     FROM calendar_events WHERE id = $1 AND user_id = $2`,
    [parsed.data.eventId, ctx.userId]
  );
  const row = res.rows[0];
  if (!row) return fail('Calendar event not found.', { error_code: 'not_found' });
  return ok(mapEventRow(row));
}

async function handleOpenEvent(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(eventIdArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  if (!isUuidString(parsed.data.eventId)) {
    return fail('eventId must be a valid UUID. Use list_calendar_events to find event ids.');
  }
  const res = await getPool().query<CalendarEventRow>(
    `SELECT id, title, start_time, end_time, location, description, linked_note_id
     FROM calendar_events WHERE id = $1 AND user_id = $2`,
    [parsed.data.eventId, ctx.userId]
  );
  const row = res.rows[0];
  if (!row) return fail('Calendar event not found.', { error_code: 'not_found' });
  return ok(
    {
      opened: true,
      event: mapEventRow(row),
      message: 'Opened the event in the Calendar view and showed its detail dialog.',
    },
    { type: 'open_calendar_event', eventId: row.id }
  );
}

async function handleUpdateEvent(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(updateEventArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  if (!isUuidString(parsed.data.eventId)) {
    return fail('eventId must be a valid UUID. Use list_calendar_events to find event ids.');
  }

  const { title, startTime, endTime, location, description } = parsed.data;
  const hasUpdate =
    title !== undefined ||
    startTime !== undefined ||
    endTime !== undefined ||
    location !== undefined ||
    description !== undefined;
  if (!hasUpdate) {
    return fail('Provide at least one field to update: title, startTime, endTime, location, or description.');
  }

  // Validate user-supplied date formats before touching the database.
  let parsedStart: Date | undefined;
  if (startTime !== undefined) {
    const start = parseDateArg(startTime, 'startTime');
    if (start.error || !start.date) return fail(start.error || 'Invalid startTime.');
    parsedStart = start.date;
  }
  let parsedEnd: Date | null | undefined;
  if (endTime !== undefined) {
    if (endTime.trim() === '') {
      parsedEnd = null;
    } else {
      const end = parseDateArg(endTime, 'endTime');
      if (end.error) return fail(end.error);
      parsedEnd = end.date ?? null;
    }
  }

  const pool = getPool();
  const existingRes = await pool.query<CalendarEventRow>(
    `SELECT id, title, start_time, end_time, location, description, linked_note_id
     FROM calendar_events WHERE id = $1 AND user_id = $2`,
    [parsed.data.eventId, ctx.userId]
  );
  const existing = existingRes.rows[0];
  if (!existing) return fail('Calendar event not found.', { error_code: 'not_found' });

  const nextTitle = title !== undefined ? title : existing.title;
  const nextStart = parsedStart ?? new Date(existing.start_time);
  let nextEnd: Date | null = existing.end_time ? new Date(existing.end_time) : null;
  if (parsedEnd !== undefined) nextEnd = parsedEnd;
  if (nextEnd && nextEnd.getTime() < nextStart.getTime()) {
    return fail('endTime must be after startTime.');
  }

  let nextLocation = existing.location;
  if (location !== undefined) nextLocation = location.trim() || null;

  let nextDescription = existing.description;
  if (description !== undefined) nextDescription = description.trim() || null;

  const res = await pool.query<CalendarEventRow>(
    `UPDATE calendar_events
     SET title = $1, start_time = $2, end_time = $3, location = $4, description = $5
     WHERE id = $6 AND user_id = $7
     RETURNING id, title, start_time, end_time, location, description, linked_note_id`,
    [nextTitle, nextStart, nextEnd, nextLocation, nextDescription, parsed.data.eventId, ctx.userId]
  );
  const row = res.rows[0];
  if (!row) return fail('Calendar event not found.', { error_code: 'not_found' });
  publishWorkspaceEvent(ctx.userId, { resource: 'calendar', id: row.id });
  await audit(ctx, 'agent.update_calendar_event', 'calendar_event', row.id, { title: row.title });
  return ok({
    updated: true,
    event: mapEventRow(row),
    message: 'Calendar event updated.',
  });
}

async function handleDeleteEvent(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(eventIdArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  if (!isUuidString(parsed.data.eventId)) {
    return fail('eventId must be a valid UUID. Use list_calendar_events to find event ids.');
  }
  const res = await getPool().query<{ id: string; title: string }>(
    `DELETE FROM calendar_events WHERE id = $1 AND user_id = $2 RETURNING id, title`,
    [parsed.data.eventId, ctx.userId]
  );
  const row = res.rows[0];
  if (!row) return fail('Calendar event not found.', { error_code: 'not_found' });
  publishWorkspaceEvent(ctx.userId, { resource: 'calendar', id: row.id });
  await audit(ctx, 'agent.delete_calendar_event', 'calendar_event', row.id, { title: row.title });
  return ok({
    deleted: true,
    eventId: row.id,
    title: row.title,
    message: 'Calendar event deleted.',
  });
}

async function handleAddFlashcards(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(addFlashcardsArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  if (!isUuidString(parsed.data.noteId)) {
    return fail('noteId must be a valid UUID. Use search_notes or list_notes to find note ids.');
  }
  const noteId = parsed.data.noteId;
  const note = await getOwnedNote(getPool(), ctx.userId, noteId).catch(() => null);
  if (!note) return fail('Note not found.', { error_code: 'not_found' });
  if (note.is_private) return fail('This note is privacy-locked and cannot be used with AI.');
  const cards = parsed.data.cards;
  await withTransaction(async (client) => {
    for (const card of cards) {
      await client.query(
        `INSERT INTO flashcards (user_id, note_id, front, back)
         VALUES ($1, $2, $3, $4)`,
        [ctx.userId, noteId, card.front, card.back]
      );
    }
  });
  publishWorkspaceEvent(ctx.userId, { resource: 'workspace' });
  await audit(ctx, 'agent.add_flashcards', 'note', noteId, { count: cards.length });
  return ok({ created: true, noteId, count: cards.length });
}

export async function executeAgentTool(
  name: string,
  args: Record<string, unknown>,
  ctx: AgentToolContext
): Promise<AgentToolExecution> {
  try {
    switch (name) {
      case 'get_current_datetime': {
        const now = new Date();
        return ok({
          iso: now.toISOString(),
          weekday: now.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }),
          utc: now.toUTCString(),
          local: now.toString(),
        });
      }
      case 'search_notes':
        return await handleSearchNotes(args, ctx);
      case 'get_note':
        return await handleGetNote(args, ctx);
      case 'list_notes':
        return await handleListNotes(args, ctx);
      case 'list_notebooks':
        return await handleListNotebooks(args, ctx);
      case 'list_calendar_events':
        return await handleListCalendar(args, ctx);
      case 'list_flashcards':
        return await handleListFlashcards(args, ctx);
      case 'list_tasks':
        return await handleListTasks(args, ctx);
      case 'get_workspace_overview':
        return await handleWorkspaceOverview(args, ctx);
      case 'create_note':
        return await handleCreateNote(args, ctx);
      case 'append_to_note':
        return await handleAppendToNote(args, ctx);
      case 'replace_note_content':
        return await handleReplaceNoteContent(args, ctx);
      case 'update_note':
        return await handleUpdateNote(args, ctx);
      case 'delete_note':
        return await handleDeleteNote(args, ctx);
      case 'create_calendar_event':
        return await handleCreateEvent(args, ctx);
      case 'get_calendar_event':
        return await handleGetEvent(args, ctx);
      case 'open_calendar_event':
        return await handleOpenEvent(args, ctx);
      case 'update_calendar_event':
        return await handleUpdateEvent(args, ctx);
      case 'delete_calendar_event':
        return await handleDeleteEvent(args, ctx);
      case 'add_flashcards':
        return await handleAddFlashcards(args, ctx);
      default:
        return fail(`Unknown tool: ${name}. Available tools: ${TOOL_DEFINITIONS.map((t) => t.function.name).join(', ')}`);
    }
  } catch (err) {
    console.error(`[agentTools] ${name} failed:`, err instanceof Error ? err.message : err);
    return fail('Tool execution failed. Check arguments and try again.');
  }
}

/** Format a tool result for the model, truncating to the configured budget. */
export function formatToolOutputForModel(output: string, maxChars = 8000): string {
  if (output.length <= maxChars) return output;
  return `${output.slice(0, maxChars)}\n…[truncated ${output.length - maxChars} chars]`;
}

/** Convert stored/streamed tool call info into the wire shape (kept for UI/tests). */
export function toPublicToolCalls(calls: AgentToolCallInfo[]): AgentToolCallInfo[] {
  return calls.map((c) => ({
    id: c.id,
    name: c.name,
    arguments: c.arguments,
    output: c.output,
    durationMs: c.durationMs,
    error: c.error,
    status: c.status,
  }));
}

export { buildNoteContent, noteTitle };
