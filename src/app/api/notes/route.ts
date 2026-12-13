import { NextResponse } from 'next/server';
import { DEFAULT_USER_ID, withTransaction } from '@/lib/db';
import { resolveNotebookIdByName, syncNoteDerivedTables } from '@/lib/workspaceRepo';
import { Note, NoteType } from '@/lib/types';

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      title?: string;
      folder?: string;
      type?: NoteType;
      content?: string;
      tags?: string[];
      properties?: Record<string, string>;
      pinned?: boolean;
    };

    const created = await withTransaction<Note>(async (client) => {
      const notebookId = await resolveNotebookIdByName(client, body.folder);
      const res = await client.query<{
        id: string;
        notebook_id: string | null;
        title: string;
        note_type: NoteType;
        content_md: string;
        properties: Record<string, string>;
        tags: string[];
        is_pinned: boolean;
        is_archived: boolean;
        created_at: Date;
        updated_at: Date;
      }>(
        `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, properties, tags, is_pinned)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8)
         RETURNING id, notebook_id, title, note_type, content_md, properties, tags, is_pinned, is_archived, created_at, updated_at`,
        [
          DEFAULT_USER_ID,
          notebookId,
          body.title ?? '',
          body.type ?? 'Note',
          body.content ?? '',
          JSON.stringify(body.properties ?? {}),
          body.tags ?? [],
          Boolean(body.pinned),
        ]
      );
      const row = res.rows[0];
      await syncNoteDerivedTables(client, row.id, row.content_md);

      return {
        id: row.id,
        title: row.title,
        notebookId: row.notebook_id,
        folder: body.folder && body.folder.trim() ? body.folder.trim() : 'Unfiled',
        type: row.note_type,
        properties: row.properties ?? {},
        tags: row.tags ?? [],
        pinned: row.is_pinned,
        archived: row.is_archived,
        hasTranscript: false,
        transcript: [],
        snapshots: [],
        createdAt: new Date(row.created_at).getTime(),
        updatedAt: new Date(row.updated_at).getTime(),
        content: row.content_md,
      };
    });

    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create note';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
