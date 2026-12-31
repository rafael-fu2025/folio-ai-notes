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
import { notebookFilterSql, retrieveRelevantChunks, type NotebookFilter } from '@/lib/ai/rag';
import { buildNoteContent, noteTitle } from '@/lib/ai/noteContext';
import {
  deleteGuardSummary,
  emptyArtifactCounts,
  evaluateDeleteGuard,
  fetchNoteArtifactCounts,
  loadNoteSafetySnapshot,
} from '@/lib/ai/noteMetrics';
import { computeNoteRevision, displayNoteTitle, noteContentStats, stripMarkdownToText } from '@/lib/noteContent';
import { moveNoteToTrash } from '@/lib/noteTrash';
import { isServiceDisabled, serviceLabel, type ServiceKey } from '@/lib/services';
import { fetchWebPage, searchWeb, WebSearchError } from '@/lib/ai/webSearch';
import { getWebSearchConfig } from '@/lib/webSearchConfig';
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

/** Tools that reach out to the public web; only offered when web search is configured. */
export const WEB_TOOL_NAMES: ReadonlySet<string> = new Set(['web_search', 'fetch_web_page']);

/** Tools that depend on a per-user service that an admin can revoke. */
export const SERVICE_GATED_TOOL_NAMES: Readonly<Record<string, ServiceKey>> = {
  web_search: 'web_search',
  fetch_web_page: 'web_search',
  list_flashcards: 'study',
  add_flashcards: 'study',
};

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
  // Display excerpt only — never the literal "Empty note". Emptiness is reported
  // separately from stored rows via `isEmpty` (see noteContentStats).
  const visible = stripMarkdownToText(text || '');
  const raw = visible || (text || '').trim();
  if (!raw) return '';
  return raw.length > max ? `${raw.slice(0, max).trimEnd()}…` : raw;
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
        "Semantic + keyword search across the user's non-private notes and meeting transcripts. Returns matching note ids, titles, folders, and snippets. Use this first for questions about the user's notes. Inside a notebook chat it covers only that notebook unless allNotebooks is true.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Natural-language search query.' },
          scope: {
            type: 'string',
            enum: ['all', 'meetings'],
            description: 'Search everything (default) or only meeting notes/transcripts.',
          },
          allNotebooks: {
            type: 'boolean',
            description:
              'Set true to search across every notebook. When the chat runs inside a notebook, only that notebook is searched by default.',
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
        "List the user's recent non-private notes with id, title, folder, tags, updated time, and real emptiness/content info: `isEmpty` is true ONLY when the note has no title, no body, no transcript, no audio, no attachments, and no flashcards. `untitled` means the title is missing — an untitled note with content is NOT empty. Use `emptyOnly: true` to find genuinely empty notes; if it returns none, there are no empty notes. Optionally filter by folder/notebook or tag. Inside a notebook chat it lists only that notebook unless allNotebooks is true.",
      parameters: {
        type: 'object',
        properties: {
          folder: {
            type: 'string',
            description: 'Notebook/folder name to filter by ("Unfiled" for notes without a notebook).',
          },
          allNotebooks: {
            type: 'boolean',
            description:
              'Set true to list notes from every notebook. When the chat runs inside a notebook, only that notebook is listed by default.',
          },
          tag: { type: 'string', description: 'Tag to filter by.' },
          archived: { type: 'boolean', description: 'Include archived notes (default false).' },
          emptyOnly: {
            type: 'boolean',
            description:
              'Only return notes that are truly empty (no title, no body, no transcript, no audio, no attachments, no flashcards).',
          },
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
          folder: {
            type: 'string',
            description:
              'Optional notebook/folder name (created if missing). Defaults to the current notebook when the chat runs inside one.',
          },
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
        'Move a note to Trash (recoverable for 30 days). ONLY call this when the user explicitly asks to delete or remove a specific note. Empty notes can be deleted directly. A non-empty note (any title, body, transcript, audio, attachment, or flashcards) requires reading it with get_note first, then calling again with confirmNonEmpty: true and the note\'s current expectedRevision. "Untitled" never means empty.',
      parameters: {
        type: 'object',
        properties: {
          noteId: { type: 'string', description: 'The note UUID to delete.' },
          confirmNonEmpty: {
            type: 'boolean',
            description:
              'Set true only after reading a non-empty note with get_note and confirming with the user that this exact note should be deleted.',
          },
          expectedRevision: {
            type: 'string',
            description:
              'The revision returned by get_note / list_notes for the note the user reviewed. Required for non-empty notes.',
          },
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
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the public web (Serper) for current information, news, facts, or anything not in the user\'s notes. Returns numbered results with titles, links, and snippets. Cite the results you use with [n] so the user can click them.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The search query.' },
          limit: { type: 'integer', description: 'Maximum results (1-10, default 6).' },
          gl: { type: 'string', description: 'Optional two-letter country code (e.g. "us", "ph") for regional results.' },
          hl: { type: 'string', description: 'Optional two-letter language code (e.g. "en").' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_web_page',
      description:
        'Fetch a public web page and read its text. Use it after web_search when snippets are not enough (long articles, documentation). Cite the page with [n] if you rely on it.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The http(s) URL to read.' },
        },
        required: ['url'],
      },
    },
  },
];

export function getActiveToolDefinitions(opts: { disabled?: string[]; webTools?: boolean } = {}): AgentToolDefinition[] {
  const disabled = new Set((opts.disabled || []).map((n) => n.trim()).filter(Boolean));
  // Web tools are included unless explicitly turned off (e.g. no Serper key configured).
  const includeWebTools = opts.webTools !== false;
  return TOOL_DEFINITIONS.filter((t) => {
    const name = t.function.name;
    if (disabled.has(name)) return false;
    if (!includeWebTools && WEB_TOOL_NAMES.has(name)) return false;
    return true;
  });
}

export function isKnownTool(name: string): boolean {
  return TOOL_DEFINITIONS.some((t) => t.function.name === name);
}

// ---------- Argument schemas ----------

const searchNotesArgs = z.object({
  query: z.string().trim().min(1).max(1000),
  scope: z.enum(['all', 'meetings']).optional(),
  allNotebooks: z.boolean().optional(),
  limit: z.number().int().min(1).max(12).optional(),
});

const getNoteArgs = z.object({ noteId: z.string() });

const listNotesArgs = z.object({
  folder: z.string().trim().max(120).optional(),
  allNotebooks: z.boolean().optional(),
  tag: z.string().trim().max(80).optional(),
  archived: z.boolean().optional(),
  emptyOnly: z.boolean().optional(),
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

const deleteNoteArgs = z.object({
  noteId: z.string(),
  confirmNonEmpty: z.boolean().optional(),
  expectedRevision: z.string().trim().max(64).optional(),
});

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

const webSearchArgs = z.object({
  query: z.string().trim().min(1).max(400),
  limit: z.number().int().min(1).max(10).optional(),
  gl: z.string().trim().max(8).optional(),
  hl: z.string().trim().max(8).optional(),
});

const fetchWebPageArgs = z.object({
  url: z.string().trim().min(1).max(2048),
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

/**
 * Notebook restriction implied by the chat's scope. Inside a notebook chat,
 * reads cover only that notebook (or Unfiled) unless the model explicitly
 * asks for every notebook.
 */
export function ctxNotebookFilter(
  ctx: Pick<AgentToolContext, 'notebook'>,
  allNotebooks: boolean | undefined
): NotebookFilter | undefined {
  if (allNotebooks || !ctx.notebook) return undefined;
  return ctx.notebook.id ? { notebookId: ctx.notebook.id } : { unfiled: true };
}

/** Human-readable description of the notebooks a read covered, for the model. */
function coveredNotebooks(ctx: Pick<AgentToolContext, 'notebook'>, filter: NotebookFilter | undefined): string {
  if (!filter) return 'all notebooks';
  return ctx.notebook?.name || 'Unfiled';
}

/** Per-note identity/content block shared by search_notes and list_notes. */
function noteIdentityFields(input: {
  noteId: string;
  title: string;
  content: string;
  updatedAt: Date | string;
  counts: { transcriptCount: number; attachmentCount: number; hasAudio: boolean; flashcardCount: number };
}): {
  title: string;
  displayTitle: string;
  untitled: boolean;
  isEmpty: boolean;
  preview: string;
  wordCount: number;
  contentLength: number;
  revision: string;
  hasTranscript: boolean;
  attachmentCount: number;
  hasAudio: boolean;
  flashcardCount: number;
} {
  const stats = noteContentStats({ title: input.title, content: input.content, ...input.counts });
  const updatedAtMs = new Date(input.updatedAt).getTime();
  return {
    title: input.title || '',
    displayTitle: displayNoteTitle(input.title),
    untitled: !stats.hasTitle,
    isEmpty: stats.isEmpty,
    preview: stats.preview,
    wordCount: stats.wordCount,
    contentLength: stats.charCount,
    revision: computeNoteRevision({
      title: input.title,
      content: input.content,
      updatedAtMs,
      ...input.counts,
    }),
    hasTranscript: input.counts.transcriptCount > 0,
    attachmentCount: input.counts.attachmentCount,
    hasAudio: input.counts.hasAudio,
    flashcardCount: input.counts.flashcardCount,
  };
}

async function handleSearchNotes(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(searchNotesArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  const { query, scope = 'all', limit = 6, allNotebooks = false } = parsed.data;
  const notebook = ctxNotebookFilter(ctx, allNotebooks);
  const covered = coveredNotebooks(ctx, notebook);
  const aiConfig = await getAiConfigFromDb();
  const chunks = await retrieveRelevantChunks(ctx.userId, query, aiConfig, limit, scope === 'meetings', notebook);
  if (chunks.length > 0) {
    const countsByNote = await fetchNoteArtifactCounts(
      getPool(),
      ctx.userId,
      chunks.map((c) => c.noteId)
    );
    const metaRes = await getPool().query<{
      id: string;
      title: string;
      content_md: string;
      updated_at: Date;
    }>(
      `SELECT id, title, content_md, updated_at FROM notes WHERE user_id = $1 AND id = ANY($2::uuid[])`,
      [ctx.userId, Array.from(new Set(chunks.map((c) => c.noteId)))]
    );
    const metaById = new Map(metaRes.rows.map((r) => [r.id, r]));
    return ok({
      query,
      searchedNotebooks: covered,
      results: chunks.map((c) => {
        const meta = metaById.get(c.noteId);
        const counts = countsByNote.get(c.noteId) ?? emptyArtifactCounts();
        const identity = meta
          ? noteIdentityFields({
              noteId: c.noteId,
              title: meta.title,
              content: meta.content_md,
              updatedAt: meta.updated_at,
              counts,
            })
          : null;
        return {
          noteId: c.noteId,
          noteType: c.noteType,
          folder: c.folder,
          snippet: snippet(c.content, 400),
          ...(identity ?? {
            title: c.title || '',
            displayTitle: displayNoteTitle(c.title),
            untitled: !(c.title || '').trim(),
            isEmpty: false,
          }),
          score: Number.isFinite(c.score) ? Number(c.score.toFixed(4)) : undefined,
        };
      }),
    });
  }
  // Fallback: plain keyword match on title/content when embeddings are unavailable.
  const pool = getPool();
  const like = `%${query.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  // Existing parameters occupy $1..$3; the notebook filter (if any) binds $4.
  const scopeSql = notebookFilterSql(notebook, 4);
  const res = await pool.query<{
    id: string;
    title: string;
    note_type: string;
    folder: string | null;
    content_md: string;
    updated_at: Date;
  }>(
    `SELECT n.id, n.title, n.note_type, nb.name AS folder, n.content_md, n.updated_at
     FROM notes n
     LEFT JOIN notebooks nb ON nb.id = n.notebook_id
     WHERE n.user_id = $1 AND n.is_private = false AND n.is_archived = false
       AND (n.title ILIKE $2 OR n.content_md ILIKE $2)
       ${scopeSql.sql}
     ORDER BY n.updated_at DESC
     LIMIT $3`,
    [ctx.userId, like, limit, ...scopeSql.params]
  );
  const countsByNote = await fetchNoteArtifactCounts(
    pool,
    ctx.userId,
    res.rows.map((r) => r.id)
  );
  return ok({
    query,
    searchedNotebooks: covered,
    results: res.rows.map((r) => ({
      noteId: r.id,
      noteType: r.note_type,
      folder: r.folder || 'Unfiled',
      snippet: snippet(r.content_md, 400),
      ...noteIdentityFields({
        noteId: r.id,
        title: r.title,
        content: r.content_md,
        updatedAt: r.updated_at,
        counts: countsByNote.get(r.id) ?? emptyArtifactCounts(),
      }),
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
    const snapshot = await loadNoteSafetySnapshot(getPool(), ctx.userId, parsed.data.noteId);
    const note = snapshot.note;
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
    const content = `${note.content_md || ''}`.slice(0, MAX_NOTE_CONTENT_CHARS);
    const transcriptText = transcript.slice(0, MAX_NOTE_CONTENT_CHARS);
    return ok({
      noteId: note.id,
      title: snapshot.title,
      displayTitle: snapshot.displayTitle,
      untitled: snapshot.untitled,
      isEmpty: snapshot.stats.isEmpty,
      preview: snapshot.stats.preview,
      wordCount: snapshot.stats.wordCount,
      contentLength: snapshot.stats.charCount,
      revision: snapshot.revision,
      noteType: note.note_type,
      folder: snapshot.folder,
      tags: note.tags || [],
      pinned: note.is_pinned,
      archived: note.is_archived,
      hasTranscript: snapshot.transcriptCount > 0,
      attachmentCount: snapshot.attachmentCount,
      hasAudio: snapshot.hasAudio,
      flashcardCount: snapshot.flashcardCount,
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
  const {
    folder,
    tag,
    archived = false,
    limit = 20,
    allNotebooks = false,
    emptyOnly = false,
  } = parsed.data;
  const pool = getPool();
  const cond: string[] = ['n.user_id = $1', 'n.is_private = false', 'n.is_archived = $2'];
  const params: unknown[] = [ctx.userId, archived];
  let idx = 3;
  let listedNotebooks = 'all notebooks';
  if (folder) {
    if (folder.trim().toLowerCase() === 'unfiled') {
      cond.push('n.notebook_id IS NULL');
    } else {
      cond.push(`lower(nb.name) = lower($${idx++})`);
      params.push(folder);
    }
    listedNotebooks = folder;
  } else {
    // Inside a notebook chat, list that notebook only unless asked otherwise.
    const scope = notebookFilterSql(ctxNotebookFilter(ctx, allNotebooks), idx);
    if (scope.sql) {
      // notebookFilterSql returns a leading "AND ..." fragment for use after an
      // existing WHERE clause; cond[] entries are joined with AND, so strip it.
      cond.push(scope.sql.replace(/^\s*AND\s+/i, ''));
      params.push(...scope.params);
      idx += scope.params.length;
      listedNotebooks = coveredNotebooks(ctx, ctxNotebookFilter(ctx, allNotebooks));
    }
  }
  if (tag) {
    cond.push(`$${idx++} = ANY(n.tags)`);
    params.push(tag);
  }
  if (emptyOnly) {
    // Exact SQL definition of empty: no title, no body, and no attached artifacts.
    cond.push(`btrim(n.title) = ''`, `btrim(n.content_md) = ''`);
    cond.push(
      `NOT EXISTS (SELECT 1 FROM transcript_segments ts WHERE ts.note_id = n.id AND ts.user_id = n.user_id)`
    );
    cond.push(`NOT EXISTS (SELECT 1 FROM attachments a WHERE a.note_id = n.id AND a.user_id = n.user_id)`);
    cond.push(`NOT EXISTS (SELECT 1 FROM audio_recordings ar WHERE ar.note_id = n.id AND ar.user_id = n.user_id)`);
    cond.push(`NOT EXISTS (SELECT 1 FROM flashcards f WHERE f.note_id = n.id AND f.user_id = n.user_id)`);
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
  const countsByNote = await fetchNoteArtifactCounts(
    pool,
    ctx.userId,
    res.rows.map((r) => r.id)
  );
  const notes = res.rows.map((r) => {
    const counts = countsByNote.get(r.id) ?? emptyArtifactCounts();
    const identity = noteIdentityFields({
      noteId: r.id,
      title: r.title,
      content: r.content_md,
      updatedAt: r.updated_at,
      counts,
    });
    return {
      noteId: r.id,
      noteType: r.note_type,
      folder: r.folder || 'Unfiled',
      tags: r.tags || [],
      updatedAt: new Date(r.updated_at).toISOString(),
      snippet: snippet(r.content_md),
      ...identity,
    };
  });
  return ok({
    listedNotebooks,
    emptyOnly,
    notes,
    ...(emptyOnly ? { emptyNotes: notes } : {}),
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
    // Inside a notebook chat, new notes go to that notebook unless another one
    // is named. Using its id directly also avoids creating a notebook by typo.
    const notebookId = folder
      ? await resolveNotebookIdByName(client, folder, ctx.userId)
      : (ctx.notebook?.id ?? null);
    const targetFolder = folder || ctx.notebook?.name || 'Unfiled';
    const res = await client.query<{ id: string; title: string; created_at: Date }>(
      `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, tags)
       VALUES ($1, $2, $3, $4, $5, $6::text[])
       RETURNING id, title, created_at`,
      [ctx.userId, notebookId, title, type, content, tags]
    );
    const row = res.rows[0];
    // Never make blocking network embedding calls inside an interactive tool transaction:
    // keep full-text chunks, tasks, and wiki-links fresh in ~50ms.
    await syncNoteDerivedTables(client, row.id, content, title, ctx.userId, {
      isPrivate: false,
      skipEmbeddings: true,
    });
    return { id: row.id, title: row.title, folder: targetFolder };
  });
  publishWorkspaceEvent(ctx.userId, { resource: 'note', id: created.id });
  await audit(ctx, 'agent.create_note', 'note', created.id, { title: created.title, folder: created.folder });
  return ok({
    created: true,
    noteId: created.id,
    title: created.title,
    folder: created.folder,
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
      await syncNoteDerivedTables(client, noteId, nextContent, existing.title, ctx.userId, {
        isPrivate: existing.is_private,
        skipEmbeddings: true,
      });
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
      await syncNoteDerivedTables(client, noteId, content, existing.title, ctx.userId, {
        isPrivate: existing.is_private,
        skipEmbeddings: true,
      });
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
        await syncNoteDerivedTables(client, noteId, nextContent, nextTitle, ctx.userId, {
          isPrivate: existing.is_private,
          skipEmbeddings: true,
        });
      } else {
        await client.query(
          `UPDATE notes
           SET title = $1, notebook_id = $2, note_type = $3, tags = $4::text[],
               is_pinned = $5, is_archived = $6, updated_at = now()
           WHERE id = $7 AND user_id = $8`,
          [nextTitle, nextNotebookId, nextType, nextTags, nextPinned, nextArchived, noteId, ctx.userId]
        );
        if (titleChanged) {
          await syncNoteDerivedTables(client, noteId, nextContent, nextTitle, ctx.userId, {
            isPrivate: existing.is_private,
            skipEmbeddings: true,
          });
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
  const { noteId, confirmNonEmpty, expectedRevision } = parsed.data;
  try {
    const outcome = await withTransaction(async (client) => {
      // Lock the note row while we measure it, so content cannot change between
      // the emptiness check and the move to Trash.
      await client.query(`SELECT id FROM notes WHERE id = $1 AND user_id = $2 FOR UPDATE`, [
        noteId,
        ctx.userId,
      ]);
      const snapshot = await loadNoteSafetySnapshot(client, ctx.userId, noteId);
      if (snapshot.note.is_private) throw new Error('PRIVATE');

      const guard = evaluateDeleteGuard(snapshot, { confirmNonEmpty, expectedRevision });
      if (!guard.allowed) {
        return { blocked: true as const, guard };
      }

      const trashed = await moveNoteToTrash(client, ctx.userId, noteId, 'agent', snapshot.stats);
      return {
        blocked: false as const,
        trashed,
        wasEmpty: snapshot.stats.isEmpty,
        summary: deleteGuardSummary(snapshot),
      };
    });

    if (outcome.blocked) {
      return fail(outcome.guard.message, {
        error_code: outcome.guard.code,
        note: outcome.guard.summary,
      });
    }

    publishWorkspaceEvent(ctx.userId, { resource: 'note', id: noteId });
    await audit(ctx, 'agent.delete_note', 'note', noteId, {
      title: outcome.trashed.summary.title,
      trashId: outcome.trashed.trashId,
      wasEmpty: outcome.wasEmpty,
    });
    return ok({
      deleted: true,
      trashed: true,
      trashId: outcome.trashed.trashId,
      noteId,
      title: outcome.summary.title,
      displayTitle: outcome.summary.displayTitle,
      wasEmpty: outcome.wasEmpty,
      message: outcome.wasEmpty
        ? 'Empty note moved to Trash (recoverable for 30 days).'
        : 'Note moved to Trash (recoverable for 30 days from the Trash view).',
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

/**
 * Resolve the Serper settings for a tool call: the route passes them in on the
 * context (so the keys are read once per chat turn); otherwise load them here.
 */
async function resolveWebSettings(ctx: AgentToolContext): Promise<{
  apiKey: string;
  apiKeys?: string[];
  keyStrategy?: import('@/lib/keyRotationOptions').KeyRotationStrategy;
  endpointUrl?: string;
  allowLocalEndpoint?: boolean;
}> {
  if (ctx.webSearch) return ctx.webSearch;
  const cfg = await getWebSearchConfig();
  return {
    apiKey: cfg.serperApiKey,
    apiKeys: cfg.serperApiKeys,
    keyStrategy: cfg.keyStrategy,
  };
}

async function handleWebSearch(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(webSearchArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  const { query, limit = 6, gl, hl } = parsed.data;
  const settings = await resolveWebSettings(ctx);
  try {
    const res = await searchWeb(query, limit, {
      ...settings,
      gl,
      hl,
      telemetry: { userId: ctx.user.id, feature: 'web_search' },
    });
    if (res.results.length === 0) {
      return ok({ query, results: [], message: 'No web results found for that query.' });
    }
    const results = res.results.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet }));
    const nums =
      ctx.registerWebSources?.(results.map((r) => ({ ...r, via: 'search' as const }))) ?? [];
    return ok({
      query: res.query,
      ...(res.answerBox ? { answerBox: res.answerBox } : {}),
      ...(res.relatedQuestions?.length ? { relatedQuestions: res.relatedQuestions } : {}),
      results: res.results.map((r, i) => ({
        ...(nums[i] ? { citation: `[${nums[i]}]` } : {}),
        title: r.title,
        url: r.url,
        snippet: r.snippet,
        ...(r.meta ? { meta: r.meta } : {}),
      })),
    });
  } catch (err) {
    if (err instanceof WebSearchError) {
      // Auth/config failures won't fix themselves by retrying: tell the model
      // to stop calling web_search and report it to the user instead.
      const fatal = err.status === 401 || err.status === 403 || /not configured/i.test(err.message);
      return fail(
        fatal
          ? `${err.message} Do not retry web search in this turn — tell the user an admin needs to fix the Serper API key in Admin Console → Web Search.`
          : err.message
      );
    }
    throw err;
  }
}

async function handleFetchWebPage(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolExecution> {
  const parsed = parseArgs(fetchWebPageArgs, args);
  if (parsed.error || !parsed.data) return fail(parsed.error || 'Invalid arguments.');
  try {
    // Security (F-19): NEVER couple fetch_web_page's allowLocal policy to
    // FOLIO_SERPER_ENDPOINT_URL. Page reads always target public URLs unless an
    // explicit non-production test flag is enabled.
    const allowLocal =
      process.env.NODE_ENV !== 'production' &&
      process.env.FOLIO_TEST_ALLOW_LOCAL_FETCH === 'true';
    const page = await fetchWebPage(parsed.data.url, {
      allowLocal,
      telemetry: { userId: ctx.user.id, feature: 'web_fetch' },
    });
    const num = ctx.registerWebSources?.([
      { title: page.title, url: page.url, snippet: page.content.slice(0, 240), via: 'page' as const },
    ])?.[0];
    return ok({
      ...(num ? { citation: `[${num}]` } : {}),
      url: page.url,
      title: page.title,
      contentType: page.contentType,
      truncated: page.truncated,
      content: page.content,
      ...(page.truncated ? { note: 'The page was truncated; it is longer than shown.' } : {}),
    });
  } catch (err) {
    if (err instanceof WebSearchError) return fail(err.message);
    throw err;
  }
}

export async function executeAgentTool(
  name: string,
  args: Record<string, unknown>,
  ctx: AgentToolContext
): Promise<AgentToolExecution> {
  try {
    // Hard per-user service gate: applies even when a model hallucinates a tool
    // that was not offered or when a stored approval is replayed.
    const requiredService = SERVICE_GATED_TOOL_NAMES[name];
    if (requiredService && isServiceDisabled(ctx.user, requiredService)) {
      return fail(
        `${serviceLabel(requiredService)} has been disabled for your account. Contact your workspace administrator.`,
        { error_code: 'service_disabled', service: requiredService }
      );
    }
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
      case 'web_search':
        return await handleWebSearch(args, ctx);
      case 'fetch_web_page':
        return await handleFetchWebPage(args, ctx);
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
