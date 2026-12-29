import { NextResponse } from 'next/server';
import {
  NotFoundError,
  apiError,
  assertSameOrigin,
  isUuid,
  parseUuidParam,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, withTransaction } from '@/lib/db';
import { getOwnedNote } from '@/lib/ownership';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { NOTE_TYPES } from '@/lib/validation';
import { syncNoteDerivedTables } from '@/lib/workspaceRepo';

export const dynamic = 'force-dynamic';

interface SnapshotRow {
  id: string;
  title: string;
  content_md: string;
  metadata: Record<string, unknown> | null;
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string; snapshotId: string }> }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam((await context.params).id, 'id');
    const snapshotId = parseUuidParam((await context.params).snapshotId, 'snapshotId');

    await ensureDatabaseReady();

    const restored = await withTransaction(async (client) => {
      const note = await getOwnedNote(client, user.id, noteId);

      const snapRes = await client.query<SnapshotRow>(
        `SELECT id, title, content_md, metadata
         FROM note_snapshots
         WHERE id = $1 AND note_id = $2 AND user_id = $3`,
        [snapshotId, noteId, user.id]
      );
      const snap = snapRes.rows[0];
      if (!snap) {
        throw new NotFoundError('Snapshot not found.');
      }

      // Server-side safety snapshot of the current state before restoring.
      const currentMetadata = {
        type: note.note_type,
        notebookId: note.notebook_id,
        tags: note.tags,
        properties: note.properties,
        pinned: note.is_pinned,
        archived: note.is_archived,
      };
      const safetyRes = await client.query<{
        id: string;
        reason: string;
        title: string;
        content_md: string;
        created_at: Date | string;
        metadata: Record<string, unknown> | null;
      }>(
        `INSERT INTO note_snapshots (user_id, note_id, reason, title, content_md, metadata)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         RETURNING id, reason, title, content_md, created_at, metadata`,
        [
          user.id,
          noteId,
          'Safety snapshot before restore',
          note.title,
          note.content_md,
          JSON.stringify(currentMetadata),
        ]
      );
      const safetyRow = safetyRes.rows[0];
      const safetySnapshot = safetyRow
        ? {
            id: safetyRow.id,
            reason: safetyRow.reason,
            savedAt: new Date(safetyRow.created_at).getTime(),
            title: safetyRow.title,
            content: safetyRow.content_md,
            metadata: safetyRow.metadata ?? undefined,
          }
        : undefined;

      const meta =
        snap.metadata && typeof snap.metadata === 'object' && !Array.isArray(snap.metadata)
          ? (snap.metadata as Record<string, unknown>)
          : null;

      let tags = note.tags ?? [];
      let properties: Record<string, unknown> = note.properties ?? {};
      let noteType = note.note_type;
      let notebookId: string | null = note.notebook_id;
      let isPinned = note.is_pinned;
      let isArchived = note.is_archived;

      if (meta) {
        if (Array.isArray(meta.tags)) {
          tags = meta.tags
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim())
            .filter(Boolean)
            .slice(0, 100);
        }
        if (
          meta.properties &&
          typeof meta.properties === 'object' &&
          !Array.isArray(meta.properties)
        ) {
          properties = meta.properties as Record<string, unknown>;
        }
        if (typeof meta.type === 'string' && (NOTE_TYPES as readonly string[]).includes(meta.type)) {
          noteType = meta.type;
        }
        if ('notebookId' in meta) {
          const candidate = meta.notebookId;
          if (typeof candidate === 'string' && isUuid(candidate)) {
            const nb = await client.query<{ id: string }>(
              `SELECT id FROM notebooks WHERE id = $1 AND user_id = $2`,
              [candidate, user.id]
            );
            notebookId = nb.rows[0]?.id ?? null;
          } else {
            notebookId = null;
          }
        }
        if (typeof meta.pinned === 'boolean') isPinned = meta.pinned;
        if (typeof meta.archived === 'boolean') isArchived = meta.archived;
      }

      // is_private and share_token/share_expires_at are intentionally preserved.
      const upd = await client.query<{ updated_at: Date }>(
        `UPDATE notes
         SET title = $1, content_md = $2, tags = $3::text[], properties = $4::jsonb,
             note_type = $5, notebook_id = $6, is_pinned = $7, is_archived = $8, updated_at = now()
         WHERE id = $9 AND user_id = $10
         RETURNING updated_at`,
        [
          snap.title,
          snap.content_md,
          tags,
          JSON.stringify(properties),
          noteType,
          notebookId,
          isPinned,
          isArchived,
          noteId,
          user.id,
        ]
      );
      if (!upd.rows[0]) {
        throw new NotFoundError('Note not found.');
      }

      let folder = 'Unfiled';
      if (notebookId) {
        const nb = await client.query<{ name: string }>(
          `SELECT name FROM notebooks WHERE id = $1 AND user_id = $2`,
          [notebookId, user.id]
        );
        if (nb.rows[0]?.name) {
          folder = nb.rows[0].name;
        }
      }

      await syncNoteDerivedTables(client, noteId, snap.content_md, snap.title, user.id);

      return {
        title: snap.title,
        content: snap.content_md,
        updatedAt: new Date(upd.rows[0].updated_at).getTime(),
        tags,
        properties,
        type: noteType,
        notebookId,
        folder,
        pinned: isPinned,
        archived: isArchived,
        safetySnapshot,
      };
    });

    publishWorkspaceEvent(user.id, {
      resource: 'note',
      id: noteId,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json(restored);
  } catch (err) {
    return apiError(err);
  }
}
