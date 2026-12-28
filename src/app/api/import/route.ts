import { NextResponse } from 'next/server';
import matter from 'gray-matter';
import { withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { resolveNotebookIdByName, syncNoteDerivedTables } from '@/lib/workspaceRepo';
import { assertNoteCapacity } from '@/lib/tierGuards';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { apiError, assertSameOrigin, readJson, ValidationError } from '@/lib/api';
import { importPayloadSchema, NOTE_TYPES } from '@/lib/validation';
import { NoteType } from '@/lib/types';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

const MAX_IMPORT_BODY_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_CONTENT_BYTES = 20 * 1024 * 1024;
const MAX_CONTENT_CHARS = 2_000_000;
const MAX_TITLE_CHARS = 500;
const MAX_FOLDER_CHARS = 120;
const MAX_TAG_CHARS = 64;
const MAX_TAGS = 100;
const MAX_PROPERTIES = 100;

const NOTE_TYPE_BY_LOWER = new Map<string, NoteType>(
  NOTE_TYPES.map((t) => [t.toLowerCase(), t as NoteType])
);

const RESERVED_FRONTMATTER_KEYS = new Set([
  'title',
  'folder',
  'notebook',
  'type',
  'tags',
  'pinned',
  'created',
  'updated',
]);

interface NoteDraft {
  title: string;
  folder: string;
  type: NoteType;
  tags: string[];
  properties: Record<string, unknown>;
  pinned: boolean;
  content: string;
}

function normalizeNoteType(value: unknown): NoteType {
  if (typeof value !== 'string') return 'Note';
  const trimmed = value.trim();
  if ((NOTE_TYPES as readonly string[]).includes(trimmed)) return trimmed as NoteType;
  return NOTE_TYPE_BY_LOWER.get(trimmed.toLowerCase()) ?? 'Note';
}

function cleanTitle(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS);
}

function cleanFolder(value: unknown): string {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER_CHARS);
  return clean || 'Imported';
}

function normalizeTags(value: unknown): string[] {
  const raw: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' || typeof item === 'number') raw.push(String(item));
    }
  } else if (typeof value === 'string') {
    raw.push(...value.split(','));
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const entry of raw) {
    const tag = entry.trim().replace(/^#+/, '').trim().slice(0, MAX_TAG_CHARS);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= MAX_TAGS) break;
  }
  return tags;
}

function normalizeProperties(value: unknown, stringifyValues = false): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [rawKey, val] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_PROPERTIES) break;
    const key = rawKey.trim().slice(0, 100);
    if (
      !key ||
      RESERVED_FRONTMATTER_KEYS.has(key.toLowerCase()) ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      continue;
    }
    if (val === undefined || val === null) continue;
    if (stringifyValues) {
      let str: string;
      if (typeof val === 'string') {
        str = val;
      } else if (typeof val === 'number' || typeof val === 'boolean') {
        str = String(val);
      } else {
        try {
          str = JSON.stringify(val);
        } catch {
          continue;
        }
      }
      if (str === undefined) continue;
      out[key] = str.length > 10_000 ? str.slice(0, 10_000) : str;
    } else if (typeof val === 'string') {
      out[key] = val.length > 10_000 ? val.slice(0, 10_000) : val;
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      out[key] = val;
    } else {
      try {
        const json = JSON.stringify(val);
        if (json && json.length <= 10_000) out[key] = val;
      } catch {
        // skip unserializable values
      }
    }
    count += 1;
  }
  return out;
}

function sanitizeBaseName(name: string): string {
  const base = String(name || '')
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  return base;
}

function parseJsonFile(filename: string, raw: string): NoteDraft[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError(`${filename}: invalid JSON.`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new ValidationError(`${filename}: expected a JSON object.`);
  }

  let list: unknown[];
  if (Array.isArray((parsed as { notes?: unknown }).notes)) {
    list = (parsed as { notes: unknown[] }).notes;
  } else if (
    'content' in (parsed as Record<string, unknown>) ||
    'content_md' in (parsed as Record<string, unknown>) ||
    'title' in (parsed as Record<string, unknown>)
  ) {
    list = [parsed];
  } else {
    throw new ValidationError(`${filename}: expected a "notes" array or a note object.`);
  }

  const drafts: NoteDraft[] = [];
  list.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ValidationError(`${filename}: note ${index + 1} is not an object.`);
    }
    const n = item as Record<string, unknown>;
    const contentValue = n.content !== undefined ? n.content : n.content_md;
    if (contentValue !== undefined && contentValue !== null && typeof contentValue !== 'string') {
      throw new ValidationError(`${filename}: note ${index + 1} has a non-string content.`);
    }
    const content = typeof contentValue === 'string' ? contentValue : '';
    if (content.length > MAX_CONTENT_CHARS) {
      throw new ValidationError(`${filename}: note ${index + 1} exceeds the 2 MB content limit.`);
    }
    const title = cleanTitle(n.title) || 'Untitled';
    drafts.push({
      title,
      folder: cleanFolder(n.folder ?? n.notebook),
      type: normalizeNoteType(n.type),
      tags: normalizeTags(n.tags),
      properties: normalizeProperties(n.properties),
      pinned: Boolean(n.pinned),
      content,
    });
  });
  return drafts;
}

function parseMatterSafe(raw: string): { data: Record<string, unknown>; content: string } {
  try {
    const parsed = matter(raw);
    return {
      data:
        parsed.data && typeof parsed.data === 'object'
          ? (parsed.data as Record<string, unknown>)
          : {},
      content: typeof parsed.content === 'string' ? parsed.content : '',
    };
  } catch {
    // Malformed frontmatter: treat the whole file as plain content.
    return { data: {}, content: raw };
  }
}

function getCaseInsensitive(
  data: Record<string, unknown>,
  ...names: string[]
): unknown {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(data, name)) return data[name];
  }
  const lowerNames = new Set(names.map((n) => n.toLowerCase()));
  for (const [key, value] of Object.entries(data)) {
    if (lowerNames.has(key.toLowerCase())) return value;
  }
  return undefined;
}

function parseTextFile(filename: string, raw: string): NoteDraft[] {
  if (raw.length > MAX_CONTENT_CHARS) {
    throw new ValidationError(`${filename}: file exceeds the 2 MB content limit.`);
  }
  const { data, content } = parseMatterSafe(raw);

  const rawTitle = getCaseInsensitive(data, 'title');
  const rawFolder = getCaseInsensitive(data, 'folder', 'notebook');
  const rawType = getCaseInsensitive(data, 'type');
  const rawTags = getCaseInsensitive(data, 'tags');
  const rawPinned = getCaseInsensitive(data, 'pinned');

  const baseName = sanitizeBaseName(filename).replace(/\.(md|markdown|txt)$/i, '').trim();
  let title = cleanTitle(rawTitle);
  if (!title) title = cleanTitle(baseName);
  if (!title || title === 'Untitled') {
    const heading = content.match(/^#\s+(.+)$/m);
    if (heading) title = cleanTitle(heading[1]);
  }
  if (!title) title = 'Untitled';

  const tags = normalizeTags(rawTags);
  const properties = normalizeProperties(data, true);
  const type = normalizeNoteType(rawType);
  const folder = cleanFolder(rawFolder);

  return [
    {
      title,
      folder,
      type,
      tags,
      properties,
      pinned: rawPinned === true || rawPinned === 'true',
      content: content.length > MAX_CONTENT_CHARS ? content.slice(0, MAX_CONTENT_CHARS) : content,
    },
  ];
}

export async function POST(req: Request) {
  try {
    const user = await requireServiceUser('imports');
    const userId = user.id;
    assertSameOrigin(req);
    await enforceRateLimitAsync(req, 'import', { max: 20, windowMs: 60_000 });

    const body = await readJson(req, importPayloadSchema, MAX_IMPORT_BODY_BYTES);

    const totalBytes = body.files.reduce(
      (sum, f) => sum + Buffer.byteLength(f.content || '', 'utf8'),
      0
    );
    if (totalBytes > MAX_TOTAL_CONTENT_BYTES) {
      throw new ValidationError('Import payload is too large.');
    }

    // Parse every file outside the DB transaction so validation failures never
    // leave partial writes behind.
    const drafts: NoteDraft[] = [];
    const errors: string[] = [];
    let skippedZip = 0;
    for (const file of body.files) {
      const filename = sanitizeBaseName(file.name) || 'Imported';
      const lower = filename.toLowerCase();
      try {
        if (lower.endsWith('.zip')) {
          skippedZip += 1;
          continue;
        }
        if (lower.endsWith('.json')) {
          drafts.push(...parseJsonFile(filename, file.content || ''));
        } else {
          drafts.push(...parseTextFile(filename, file.content || ''));
        }
      } catch (err) {
        if (err instanceof ValidationError) {
          errors.push(err.message);
        } else {
          errors.push(`${filename}: could not be parsed.`);
        }
      }
    }

    if (errors.length > 0) {
      throw new ValidationError(errors[0]);
    }
    if (drafts.length === 0) {
      throw new ValidationError(
        skippedZip > 0 ? 'ZIP import is not supported.' : 'No importable notes were found.'
      );
    }

    const importedCount = await withTransaction(async (client) => {
      let count = 0;
      for (const draft of drafts) {
        await assertNoteCapacity(client, user);
        const nbId = await resolveNotebookIdByName(client, draft.folder, userId);
        const res = await client.query<{ id: string }>(
          `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, properties, tags, is_pinned)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8)
           RETURNING id`,
          [
            userId,
            nbId,
            draft.title || 'Untitled',
            draft.type,
            draft.content,
            JSON.stringify(draft.properties || {}),
            draft.tags,
            draft.pinned,
          ]
        );
        await syncNoteDerivedTables(client, res.rows[0].id, draft.content, draft.title, userId);
        count += 1;
      }
      return count;
    });

    publishWorkspaceEvent(userId, { resource: 'workspace' });
    return NextResponse.json({ ok: true, importedCount });
  } catch (err) {
    return apiError(err);
  }
}
