import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { getCurrentUserId, requireUser } from '@/lib/auth';
import { resyncWikiLinksForTitle, resolveNotebookByName, syncNoteDerivedTables } from '@/lib/workspaceRepo';
import { assertNoteCapacity } from '@/lib/tierGuards';
import { apiError, parseIntParam, readJson, assertSameOrigin } from '@/lib/api';
import { noteCreateSchema } from '@/lib/validation';
import { Note, NoteType } from '@/lib/types';
import { publishWorkspaceEvent } from '@/lib/realtime';

export const dynamic = 'force-dynamic';

const MAX_JSON_BYTES = 5 * 1024 * 1024;

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, '!$&');
}

function toMsOrNull(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export async function GET(req: Request) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    const { searchParams } = new URL(req.url);

    const page = parseIntParam(searchParams.get('page'), {
      name: 'page',
      min: 1,
      defaultValue: 1,
    });
    const parsedLimit = parseIntParam(searchParams.get('limit'), {
      name: 'limit',
      defaultValue: 20,
    });
    const pageSize = Math.min(100, Math.max(1, parsedLimit));
    const offset = (page - 1) * pageSize;
    const archived = searchParams.get('archived') === 'true';

    const conditions: string[] = ['n.user_id = $1', 'n.is_archived = $2'];
    const params: unknown[] = [userId, archived];
    const addParam = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const tag = searchParams.get('tag')?.trim();
    if (tag) {
      conditions.push(`${addParam(tag)} = ANY(n.tags)`);
    }

    const folderRaw = searchParams.get('folder') ?? searchParams.get('notebook');
    const folder = folderRaw?.trim();
    if (folder) {
      if (folder === 'Unfiled') {
        conditions.push('n.notebook_id IS NULL');
      } else {
        conditions.push(`nb.name = ${addParam(folder)}`);
      }
    }

    const q = searchParams.get('q')?.trim();
    if (q) {
      const placeholder = addParam(`%${escapeLike(q)}%`);
      conditions.push(
        `(n.title ILIKE ${placeholder} ESCAPE '!' OR n.content_md ILIKE ${placeholder} ESCAPE '!')`
      );
    }

    const where = conditions.join(' AND ');
    const pool = getPool();

    const [countRes, rowsRes] = await Promise.all([
      pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM notes n
         LEFT JOIN notebooks nb ON nb.id = n.notebook_id
         WHERE ${where}`,
        params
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
        is_private: boolean;
        share_token: string | null;
        share_expires_at: Date | string | null;
        has_transcript: boolean;
        has_audio: boolean;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT n.id, n.notebook_id, nb.name AS notebook_name, n.title, n.note_type, n.content_md,
                n.properties, n.tags, n.is_pinned, n.is_archived, n.is_private, n.share_token,
                n.share_expires_at, n.created_at, n.updated_at,
                EXISTS(
                  SELECT 1 FROM transcript_segments ts
                  WHERE ts.note_id = n.id AND ts.user_id = n.user_id
                ) AS has_transcript,
                EXISTS(
                  SELECT 1 FROM audio_recordings ar
                  WHERE ar.note_id = n.id AND ar.user_id = n.user_id
                ) AS has_audio
         FROM notes n
         LEFT JOIN notebooks nb ON nb.id = n.notebook_id
         WHERE ${where}
         ORDER BY n.is_pinned DESC, n.updated_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, offset]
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
      isPrivate: Boolean(r.is_private),
      shareToken: r.share_token ?? null,
      shareExpiresAt: toMsOrNull(r.share_expires_at),
      hasTranscript: Boolean(r.has_transcript),
      hasAudio: Boolean(r.has_audio),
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
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const userId = user.id;
    assertSameOrigin(req);
    const body = await readJson(req, noteCreateSchema, MAX_JSON_BYTES);

    const created = await withTransaction<Note>(async (client) => {
      await assertNoteCapacity(client, user);
      const notebook = await resolveNotebookByName(client, body.folder, userId);
      const notebookId = notebook?.id ?? null;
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
        is_private: boolean;
        share_token: string | null;
        share_expires_at: Date | string | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, properties, tags, is_pinned)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8)
         RETURNING id, notebook_id, title, note_type, content_md, properties, tags, is_pinned,
                   is_archived, is_private, share_token, share_expires_at, created_at, updated_at`,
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
        folder: notebook?.name ?? 'Unfiled',
        type: row.note_type,
        properties: (row.properties ?? {}) as Record<string, string>,
        tags: row.tags ?? [],
        pinned: row.is_pinned,
        archived: row.is_archived,
        isPrivate: Boolean(row.is_private),
        shareToken: row.share_token ?? null,
        shareExpiresAt: toMsOrNull(row.share_expires_at),
        hasTranscript: false,
        hasAudio: false,
        transcript: [],
        snapshots: [],
        createdAt: new Date(row.created_at).getTime(),
        updatedAt: new Date(row.updated_at).getTime(),
        content: row.content_md,
      };
    });

    publishWorkspaceEvent(userId, {
      resource: 'note',
      id: created.id,
      clientId: req.headers.get('x-folio-client-id'),
    });
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
