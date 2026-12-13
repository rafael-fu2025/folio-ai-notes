import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { resolveNotebookIdByName, syncNoteDerivedTables } from '@/lib/workspaceRepo';
import { NoteType } from '@/lib/types';

const VALID_TYPES = new Set<NoteType>(['Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip']);

interface ParsedMarkdown {
  title: string;
  folder: string;
  type: NoteType;
  tags: string[];
  properties: Record<string, string>;
  content: string;
}

function parseFrontmatterMarkdown(filename: string, raw: string): ParsedMarkdown {
  let content = raw.replace(/\r\n/g, '\n');
  let title = filename.replace(/\.(md|markdown|txt)$/i, '').trim() || 'Imported Note';
  let folder = 'Imported';
  let type: NoteType = 'Note';
  const tags: string[] = [];
  const properties: Record<string, string> = {};

  if (content.startsWith('---\n')) {
    const endIdx = content.indexOf('\n---\n', 4);
    if (endIdx !== -1) {
      const fmBlock = content.slice(4, endIdx);
      content = content.slice(endIdx + 5).trimStart();
      for (const line of fmBlock.split('\n')) {
        const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
        if (!m) continue;
        const key = m[1].toLowerCase();
        const rawVal = m[2].trim().replace(/^["']|["']$/g, '');
        if (!rawVal) continue;
        if (key === 'title') {
          title = rawVal;
        } else if (key === 'folder' || key === 'notebook') {
          folder = rawVal;
        } else if (key === 'type' && VALID_TYPES.has(rawVal as NoteType)) {
          type = rawVal as NoteType;
        } else if (key === 'tags') {
          const parsed = rawVal
            .replace(/^\[|\]$/g, '')
            .split(',')
            .map((t) => t.trim().replace(/^["'#]+|["']+$/g, ''))
            .filter(Boolean);
          tags.push(...parsed);
        } else if (!['pinned', 'created', 'updated'].includes(key)) {
          properties[key] = rawVal;
        }
      }
    }
  }

  // Extract # heading if filename was generic
  const headingMatch = content.match(/^#\s+(.+)$/m);
  if (headingMatch && (!title || title === 'Imported Note')) {
    title = headingMatch[1].trim();
  }

  return {
    title,
    folder,
    type,
    tags: Array.from(new Set(tags)),
    properties,
    content,
  };
}

export async function POST(req: Request) {
  try {
    const userId = await getCurrentUserId();
    const body = (await req.json()) as {
      files?: Array<{ name: string; content: string }>;
    };

    const files = Array.isArray(body.files) ? body.files : [];
    if (files.length === 0) {
      return NextResponse.json({ error: 'No files provided for import.' }, { status: 400 });
    }

    const importedCount = await withTransaction(async (client) => {
      let count = 0;

      for (const file of files) {
        const lower = (file.name || '').toLowerCase();
        if (lower.endsWith('.json')) {
          try {
            const parsed = JSON.parse(file.content) as {
              notes?: Array<{
                title?: string;
                folder?: string;
                type?: NoteType;
                tags?: string[];
                properties?: Record<string, string>;
                content?: string;
                pinned?: boolean;
              }>;
            };
            const list = Array.isArray(parsed.notes) ? parsed.notes : [];
            for (const n of list) {
              const nbId = await resolveNotebookIdByName(client, n.folder || 'Imported', userId);
              const noteType = n.type && VALID_TYPES.has(n.type) ? n.type : 'Note';
              const res = await client.query<{ id: string }>(
                `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, properties, tags, is_pinned)
                 VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8)
                 RETURNING id`,
                [
                  userId,
                  nbId,
                  n.title || 'Imported Note',
                  noteType,
                  n.content || '',
                  JSON.stringify(n.properties || {}),
                  Array.isArray(n.tags) ? n.tags : [],
                  Boolean(n.pinned),
                ]
              );
              await syncNoteDerivedTables(client, res.rows[0].id, n.content || '', n.title || 'Imported Note', userId);
              count += 1;
            }
          } catch {
            // Skip invalid JSON files
          }
          continue;
        }

        const parsed = parseFrontmatterMarkdown(file.name || 'Imported.md', file.content || '');
        const nbId = await resolveNotebookIdByName(client, parsed.folder, userId);
        const res = await client.query<{ id: string }>(
          `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, properties, tags)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[])
           RETURNING id`,
          [
            userId,
            nbId,
            parsed.title,
            parsed.type,
            parsed.content,
            JSON.stringify(parsed.properties),
            parsed.tags,
          ]
        );
        await syncNoteDerivedTables(client, res.rows[0].id, parsed.content, parsed.title, userId);
        count += 1;
      }

      return count;
    });

    return NextResponse.json({ ok: true, importedCount });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Import failed';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
