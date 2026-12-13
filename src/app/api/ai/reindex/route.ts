import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { syncNoteChunks } from '@/lib/ai/rag';

export async function POST() {
  try {
    const userId = await getCurrentUserId();
    const aiConfig = await getAiConfigFromDb(userId);

    const summary = await withTransaction(async (client) => {
      const notesRes = await client.query<{ id: string; title: string; content_md: string }>(
        `SELECT id, title, content_md FROM notes WHERE user_id = $1 AND is_archived = false AND is_private = false`,
        [userId]
      );

      let totalChunks = 0;
      let totalEmbeddings = 0;

      for (const note of notesRes.rows) {
        const embedded = await syncNoteChunks(
          client,
          userId,
          note.id,
          note.title,
          note.content_md,
          aiConfig
        );
        totalEmbeddings += embedded;
        const countRes = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM note_chunks WHERE note_id = $1 AND user_id = $2`,
          [note.id, userId]
        );
        totalChunks += Number(countRes.rows[0]?.cnt || 0);
      }

      return {
        notesIndexed: notesRes.rows.length,
        chunksCreated: totalChunks,
        embeddingsCreated: totalEmbeddings,
      };
    });

    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to re-index notes';
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
