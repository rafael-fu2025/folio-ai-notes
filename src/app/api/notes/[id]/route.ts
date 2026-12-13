import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { resolveNotebookIdByName, syncNoteDerivedTables } from '@/lib/workspaceRepo';
import { NoteType } from '@/lib/types';

export async function PATCH(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const userId = await getCurrentUserId();
    const noteId = context.params.id;
    const body = (await req.json()) as {
      title?: string;
      folder?: string;
      type?: NoteType;
      content?: string;
      tags?: string[];
      properties?: Record<string, string>;
      pinned?: boolean;
      archived?: boolean;
      isPrivate?: boolean;
    };

    const updated = await withTransaction(async (client) => {
      const sets: string[] = [];
      const params: unknown[] = [];
      let idx = 1;

      if (body.title !== undefined) {
        sets.push(`title = $${idx++}`);
        params.push(body.title);
      }
      if (body.folder !== undefined) {
        const notebookId = await resolveNotebookIdByName(client, body.folder, userId);
        sets.push(`notebook_id = $${idx++}`);
        params.push(notebookId);
      }
      if (body.type !== undefined) {
        sets.push(`note_type = $${idx++}`);
        params.push(body.type);
      }
      if (body.content !== undefined) {
        sets.push(`content_md = $${idx++}`);
        params.push(body.content);
      }
      if (body.tags !== undefined) {
        sets.push(`tags = $${idx++}::text[]`);
        params.push(body.tags);
      }
      if (body.properties !== undefined) {
        sets.push(`properties = $${idx++}::jsonb`);
        params.push(JSON.stringify(body.properties));
      }
      if (body.pinned !== undefined) {
        sets.push(`is_pinned = $${idx++}`);
        params.push(body.pinned);
      }
      if (body.archived !== undefined) {
        sets.push(`is_archived = $${idx++}`);
        params.push(body.archived);
      }
      if (body.isPrivate !== undefined) {
        sets.push(`is_private = $${idx++}`);
        params.push(Boolean(body.isPrivate));
      }

      sets.push(`updated_at = now()`);
      params.push(noteId, userId);

      const res = await client.query<{ id: string; content_md: string; updated_at: Date }>(
        `UPDATE notes SET ${sets.join(', ')}
         WHERE id = $${idx++} AND user_id = $${idx++}
         RETURNING id, content_md, updated_at`,
        params
      );

      if (!res.rows[0]) {
        return null;
      }

      if (body.isPrivate === true) {
        await client.query(`DELETE FROM note_chunks WHERE note_id = $1 AND user_id = $2`, [noteId, userId]);
      } else if (body.content !== undefined || body.isPrivate === false) {
        await syncNoteDerivedTables(client, noteId, res.rows[0].content_md, undefined, userId);
      }

      return {
        id: res.rows[0].id,
        updatedAt: new Date(res.rows[0].updated_at).getTime(),
      };
    });

    if (!updated) {
      return NextResponse.json({ error: 'Note not found.' }, { status: 404 });
    }
    publishWorkspaceEvent(userId, { resource: 'note', id: noteId, clientId: req.headers.get('x-folio-client-id') });
    return NextResponse.json(updated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update note';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    await getPool().query(`DELETE FROM notes WHERE id = $1 AND user_id = $2`, [
      context.params.id,
      userId,
    ]);
    publishWorkspaceEvent(userId, { resource: 'note', id: context.params.id, clientId: _req.headers.get('x-folio-client-id') });
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to delete note';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
