import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { getCurrentUser, getCurrentUserId } from '@/lib/auth';
import { WORKSPACE_TIERS, normalizeTier } from '@/lib/tiers';
import { resolveNotebookIdByName, syncNoteDerivedTables } from '@/lib/workspaceRepo';
import { Note, NoteType } from '@/lib/types';
import { publishWorkspaceEvent } from '@/lib/realtime';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    const { searchParams } = new URL(req.url);
    const page = Math.max(1, Number(searchParams.get('page') || 1));
    const pageSize = Math.min(100, Math.max(1, Number(searchParams.get('limit') || 20)));
    const offset = (page - 1) * pageSize;
    const archived = searchParams.get('archived') === 'true';

    const pool = getPool();
    const [countRes, rowsRes] = await Promise.all([
      pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM notes WHERE user_id = $1 AND is_archived = $2`,
        [userId, archived]
      ),
      pool.query<{
        id: string;
        notebook_id: string | null;
        notebook_name: string | null;
        title: string;
        note_type: NoteType;
        content_md: string;
        properties: Record<string, string> | null;
        tags: string[] | null;
        is_pinned: boolean;
        is_archived: boolean;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT n.id, n.notebook_id, nb.name AS notebook_name, n.title, n.note_type, n.content_md,
                n.properties, n.tags, n.is_pinned, n.is_archived, n.created_at, n.updated_at
         FROM notes n
         LEFT JOIN notebooks nb ON nb.id = n.notebook_id
         WHERE n.user_id = $1 AND n.is_archived = $2
         ORDER BY n.is_pinned DESC, n.updated_at DESC
         LIMIT $3 OFFSET $4`,
        [userId, archived, pageSize, offset]
      ),
    ]);

    const total = Number(countRes.rows[0]?.total || 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const notes: Note[] = rowsRes.rows.map((r) => ({
      id: r.id,
      title: r.title,
      notebookId: r.notebook_id,
      folder: r.notebook_name || 'Unfiled',
      type: r.note_type,
      properties: r.properties ?? {},
      tags: r.tags ?? [],
      pinned: r.is_pinned,
      archived: r.is_archived,
      hasTranscript: false,
      transcript: [],
      snapshots: [],
      createdAt: new Date(r.created_at).getTime(),
      updatedAt: new Date(r.updated_at).getTime(),
      content: r.content_md,
    }));

    return NextResponse.json({
      notes,
      pagination: {
        page,
        pageSize,
        total,
        totalPages,
        hasMore: page < totalPages,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to list notes';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const user = await getCurrentUser();
    const userId = user.id;
    const tierSpec = WORKSPACE_TIERS[normalizeTier(user.tier)];
    if (!user.isAdmin && tierSpec.maxNotes !== null) {
      await ensureDatabaseReady();
      const cnt = await getPool().query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM notes WHERE user_id = $1 AND is_archived = false`,
        [userId]
      );
      if (Number(cnt.rows[0]?.total || 0) >= tierSpec.maxNotes) {
        return NextResponse.json(
          { error: `Your ${tierSpec.label} plan allows up to ${tierSpec.maxNotes} active notes. Ask your admin to upgrade your workspace tier.` },
          { status: 403 }
        );
      }
    }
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
      const notebookId = await resolveNotebookIdByName(client, body.folder, userId);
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
          userId,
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
      await syncNoteDerivedTables(client, row.id, row.content_md, row.title, userId);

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

    publishWorkspaceEvent(userId, { resource: 'note', id: created.id, clientId: req.headers.get('x-folio-client-id') });
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create note';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
