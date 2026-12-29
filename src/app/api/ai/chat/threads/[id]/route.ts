import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { apiError, assertSameOrigin, parseUuidParam } from '@/lib/api';
import { deleteThread, loadThread } from '@/lib/ai/chatThreads';

export const dynamic = 'force-dynamic';

/** GET /api/ai/chat/threads/[id] — one thread's messages and compaction state. */
export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    await ensureDatabaseReady();
    const threadId = parseUuidParam((await context.params).id, 'threadId');
    const loaded = await loadThread(getPool(), user.id, threadId);
    return NextResponse.json(loaded);
  } catch (err) {
    return apiError(err);
  }
}

/**
 * DELETE /api/ai/chat/threads/[id] — remove a conversation for good (messages
 * and compaction state cascade with it). Used for previous chats whose
 * notebook was deleted; a live notebook simply gets a fresh thread when reopened.
 */
export async function DELETE(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    await ensureDatabaseReady();
    const threadId = parseUuidParam((await context.params).id, 'threadId');
    await deleteThread(getPool(), user.id, threadId);
    publishWorkspaceEvent(user.id, {
      resource: 'workspace',
      clientId: req.headers.get('x-folio-client-id') || undefined,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
