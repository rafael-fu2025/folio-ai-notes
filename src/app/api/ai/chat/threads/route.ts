import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import { aiThreadCreateSchema } from '@/lib/validation';
import { getOrCreateThread, listThreads, loadThread } from '@/lib/ai/chatThreads';

export const dynamic = 'force-dynamic';

/** GET /api/ai/chat/threads — the user's chat threads (metadata only; messages load on demand). */
export async function GET() {
  try {
    const user = await requireUser();
    await ensureDatabaseReady();
    const threads = await listThreads(getPool(), user.id);
    return NextResponse.json({ threads });
  } catch (err) {
    return apiError(err);
  }
}

/**
 * POST /api/ai/chat/threads — get-or-create the thread for a scope and return
 * it with its messages and compaction state. Idempotent, so it is safe to call
 * whenever a notebook is opened.
 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const body = await readJson(req, aiThreadCreateSchema);
    await ensureDatabaseReady();
    const pool = getPool();
    const thread = await getOrCreateThread(pool, user.id, {
      kind: body.kind,
      notebookId: body.notebookId ?? null,
    });
    const loaded = await loadThread(pool, user.id, thread.id);
    return NextResponse.json(loaded);
  } catch (err) {
    return apiError(err);
  }
}
