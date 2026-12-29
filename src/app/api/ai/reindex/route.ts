import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, jsonResponse } from '@/lib/api';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { syncNoteChunks } from '@/lib/ai/rag';
import { formatTranscriptLines } from '@/lib/ai/noteContext';
import type { OwnedTranscriptSegmentRow } from '@/lib/ownership';
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { requireServiceUser } from '@/lib/serviceGuards';

interface ReindexNoteRow {
  id: string;
  title: string;
  content_md: string;
  note_type: string;
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('ai');
    await enforceUserAndIpRateLimitAsync(req, user.id, 'ai-reindex', { max: 5, windowMs: 5 * 60_000 });

    await ensureDatabaseReady();
    const userId = user.id;
    const aiConfig = await getAiConfigFromDb();
    const pool = getPool();

    const notesRes = await pool.query<ReindexNoteRow>(
      `SELECT id, title, content_md, note_type
       FROM notes
       WHERE user_id = $1 AND is_archived = false AND is_private = false
       ORDER BY updated_at DESC
       LIMIT 1000`,
      [userId]
    );

    let notesIndexed = 0;
    let chunksCreated = 0;
    let embeddingsCreated = 0;
    const errors: Array<{ noteId: string; error: string }> = [];

    for (const note of notesRes.rows) {
      try {
        let transcriptText: string | undefined;
        if (note.note_type === 'Meeting') {
          const segRes = await pool.query<OwnedTranscriptSegmentRow>(
            `SELECT speaker, start_ms, end_ms, text
             FROM transcript_segments
             WHERE note_id = $1 AND user_id = $2
             ORDER BY start_ms ASC, created_at ASC`,
            [note.id, userId]
          );
          if (segRes.rows.length > 0) {
            transcriptText = formatTranscriptLines(segRes.rows);
          }
        }

        const result = await withTransaction(async (client) => {
          const embedded = await syncNoteChunks(
            client,
            userId,
            note.id,
            note.title,
            note.content_md,
            aiConfig,
            transcriptText ? { transcriptText } : undefined
          );
          const countRes = await client.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM note_chunks WHERE note_id = $1 AND user_id = $2`,
            [note.id, userId]
          );
          return { embedded, chunks: Number(countRes.rows[0]?.cnt || 0) };
        });

        notesIndexed += 1;
        embeddingsCreated += result.embedded;
        chunksCreated += result.chunks;
      } catch (err) {
        console.error(
          `[ai/reindex] failed to index note ${note.id}:`,
          err instanceof Error ? err.message : err
        );
        errors.push({ noteId: note.id, error: 'Failed to index note.' });
      }
    }

    return jsonResponse({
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
