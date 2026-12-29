import { NextResponse } from 'next/server';
import { stringifyFrontmatterSafe } from '@/lib/frontmatter';
import { loadWorkspace } from '@/lib/workspaceRepo';
import { createZipBuffer, safeSlug, ZipEntry } from '@/lib/zip';
import { Note } from '@/lib/types';
import { apiError, isUuid, NotFoundError, ValidationError } from '@/lib/api';

export const dynamic = 'force-dynamic';

const EXPORT_FORMATS = new Set(['zip', 'json', 'md', 'markdown', 'txt']);

const RESERVED_FRONTMATTER_KEYS = new Set([
  'title',
  'type',
  'folder',
  'tags',
  'pinned',
  'created',
  'updated',
]);

function sanitizeProperties(properties: Record<string, unknown> | null | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [rawKey, value] of Object.entries(properties || {})) {
    const key = String(rawKey).trim();
    if (!key || RESERVED_FRONTMATTER_KEYS.has(key.toLowerCase())) continue;
    if (
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      key.length > 100
    ) {
      continue;
    }
    if (value === null || value === undefined) continue;
    let str: string;
    if (typeof value === 'string') {
      str = value;
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      str = String(value);
    } else {
      try {
        str = JSON.stringify(value);
      } catch {
        continue;
      }
    }
    result[key] = str.length > 10_000 ? str.slice(0, 10_000) : str;
  }
  return result;
}

function noteToMarkdown(note: Note): string {
  const data: Record<string, unknown> = {
    title: note.title || 'Untitled',
    type: note.type,
    folder: note.folder || 'Unfiled',
  };
  if (Array.isArray(note.tags) && note.tags.length > 0) {
    data.tags = note.tags.map((t) => String(t));
  }
  data.pinned = Boolean(note.pinned);
  data.created = new Date(note.createdAt).toISOString();
  data.updated = new Date(note.updatedAt).toISOString();

  const extra = sanitizeProperties(note.properties as Record<string, unknown> | null | undefined);
  for (const [key, value] of Object.entries(extra)) {
    if (!(key in data)) data[key] = value;
  }

  const parts: string[] = [note.content || ''];
  if (note.transcript && note.transcript.length > 0) {
    const transcriptLines = note.transcript.map(
      (seg) => `- **[${seg.time}] ${seg.speaker}:** ${seg.text}`
    );
    parts.push(['## Transcript', '', ...transcriptLines].join('\n'));
  }
  const body = parts.join('\n\n');

  try {
    return stringifyFrontmatterSafe(body, data);
  } catch {
    // Fallback: never fail an export because a frontmatter value is unusual.
    const safeData: Record<string, string | boolean | string[]> = {
      title: String(data.title),
      type: String(data.type),
      folder: String(data.folder),
      pinned: Boolean(data.pinned),
      created: String(data.created),
      updated: String(data.updated),
    };
    if (Array.isArray(data.tags)) safeData.tags = data.tags.map(String);
    return stringifyFrontmatterSafe(body, safeData);
  }
}

/** Export notes without share tokens so re-imports/backups cannot leak share links. */
function sanitizeNoteForExport(note: Note): Omit<Note, 'shareToken'> {
  const { shareToken: _shareToken, ...rest } = note;
  return rest;
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const rawFormat = (searchParams.get('format') || 'zip').toLowerCase();
    if (!EXPORT_FORMATS.has(rawFormat)) {
      throw new ValidationError('Unsupported export format.');
    }

    const rawNoteId = searchParams.get('noteId');
    let noteId: string | null = null;
    if (rawNoteId !== null && rawNoteId.trim() !== '') {
      if (!isUuid(rawNoteId)) {
        throw new ValidationError('noteId must be a valid UUID.');
      }
      noteId = rawNoteId.trim().toLowerCase();
    }

    const workspace = await loadWorkspace();
    const sanitizedNotes = workspace.notes.map(sanitizeNoteForExport);

    if (noteId) {
      const target = workspace.notes.find((n) => n.id.toLowerCase() === noteId);
      if (!target) {
        throw new NotFoundError('Note not found.');
      }
      const md = noteToMarkdown(target);
      const filename = `${safeSlug(target.title || 'Untitled')}.md`;
      return new Response(md, {
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
        },
      });
    }

    if (rawFormat === 'json') {
      const payload = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          notebooks: workspace.notebooks,
          notes: sanitizedNotes,
          recipes: workspace.recipes,
        },
        null,
        2
      );
      return new Response(payload, {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="folio-workspace-backup.json"',
        },
      });
    }

    // Default: ZIP of Markdown notes organized by notebook + JSON backup
    const entries: ZipEntry[] = [];
    const usedPaths = new Set<string>();

    for (const note of workspace.notes) {
      const folderDir = safeSlug(note.folder || 'Unfiled');
      const base = safeSlug(note.title || 'Untitled');
      let candidate = `notes/${folderDir}/${base}.md`;
      let n = 2;
      while (usedPaths.has(candidate.toLowerCase())) {
        candidate = `notes/${folderDir}/${base}-${n++}.md`;
      }
      usedPaths.add(candidate.toLowerCase());
      entries.push({
        name: candidate,
        content: noteToMarkdown(note),
      });
    }

    entries.push({
      name: 'workspace.json',
      content: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          notebooks: workspace.notebooks,
          notes: sanitizedNotes,
          recipes: workspace.recipes,
        },
        null,
        2
      ),
    });

    const zipBuf = createZipBuffer(entries);
    const dateStamp = new Date().toISOString().slice(0, 10);
    return new Response(new Uint8Array(zipBuf), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="folio-export-${dateStamp}.zip"`,
      },
    });
  } catch (err) {
    return apiError(err);
  }
}
