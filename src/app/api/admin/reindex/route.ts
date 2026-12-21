import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { requireAdminUser } from '@/lib/auth';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { syncNoteChunks } from '@/lib/ai/rag';
import { formatTranscriptLines } from '@/lib/ai/noteContext';
import type { OwnedTranscriptSegmentRow } from '@/lib/ownership';
import { assertSameOrigin, apiError } from '@/lib/api';

interface ReindexRow {
  id: string;
  user_id: string;
  title: string;
  content_md: string;
  note_type: string;
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    await requireAdminUser();

    await ensureDatabaseReady();
    const pool = getPool();
    const aiConfig = await getAiConfigFromDb();

    const notesRes = await pool.query<ReindexRow>(
      `SELECT id, user_id, title, content_md, note_type
       FROM notes
       WHERE is_archived = false AND is_private = false`
    );

    let notesIndexed = 0;
    let chunksCreated = 0;
    let embeddingsCreated = 0;
    const errors: Array<{ noteId: string; error: string }> = [];

    for (const row of notesRes.rows) {
      try {
        let transcriptText: string | undefined;
        if (row.note_type === 'Meeting') {
          const segRes = await pool.query<OwnedTranscriptSegmentRow>(
            `SELECT speaker, start_ms, end_ms, text
             FROM transcript_segments
             WHERE note_id = $1 AND user_id = $2
             ORDER BY start_ms ASC, created_at ASC`,
            [row.id, row.user_id]
          );
          if (segRes.rows.length > 0) {
            transcriptText = formatTranscriptLines(segRes.rows);
          }
        }

        const result = await withTransaction(async (client) => {
          const embedded = await syncNoteChunks(
            client,
            row.user_id,
            row.id,
            row.title,
            row.content_md,
            aiConfig,
            transcriptText ? { transcriptText } : undefined
          );
          const countRes = await client.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM note_chunks WHERE note_id = $1 AND user_id = $2`,
            [row.id, row.user_id]
          );
          return { embedded, chunks: Number(countRes.rows[0]?.cnt || 0) };
        });

        notesIndexed += 1;
        chunksCreated += result.chunks;
        embeddingsCreated += result.embedded;
      } catch (err) {
        console.error(
          `[admin/reindex] failed to index note ${row.id}:`,
          err instanceof Error ? err.message : err
        );
        errors.push({ noteId: row.id, error: 'Failed to index note.' });
      }
    }

    return NextResponse.json({
      ok: true,
      notesIndexed,
      chunksCreated,
      embeddingsCreated,
      errors,
    });
  } catch (err) {
    return apiError(err);
  }
}
