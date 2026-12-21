import { NextResponse } from 'next/server';
import { clearWorkspaceData, loadWorkspace } from '@/lib/workspaceRepo';
import { requireUser } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { apiError, assertSameOrigin, AuthError, HttpError } from '@/lib/api';

export const dynamic = 'force-dynamic';

function isDbConnectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    code?: unknown;
    message?: unknown;
    errors?: Array<{ code?: unknown }>;
    cause?: { code?: unknown };
  };
  const code = typeof e.code === 'string' ? e.code : '';
  const causeCode = typeof e.cause?.code === 'string' ? e.cause.code : '';
  const connectionCodes = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'ENOTFOUND',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'EPIPE',
    '57P01',
    '57P02',
    '57P03',
    '08000',
    '08001',
    '08003',
    '08004',
    '08006',
    '08007',
    '08P01',
    '3D000',
    '42P01', // schema/table missing (migration not applied)
  ]);
  if (connectionCodes.has(code) || connectionCodes.has(causeCode)) return true;
  if (Array.isArray(e.errors) && e.errors.some((x) => connectionCodes.has(String(x?.code || '')))) {
    return true;
  }
  const message = typeof e.message === 'string' ? e.message.toLowerCase() : '';
  if (
    message.includes('econnrefused') ||
    message.includes('econnreset') ||
    message.includes('connection terminated') ||
    message.includes('timeout expired') ||
    message.includes('server closed the connection') ||
    message.includes('connect econn') ||
    message.includes('failed to connect') ||
    message.includes('cannot connect') ||
    message.includes('database_url') ||
    (message.includes('relation "') && message.includes('does not exist'))
  ) {
    return true;
  }
  return false;
}

export async function GET() {
  try {
    const data = await loadWorkspace();
    return NextResponse.json({ dbConnected: true, ...data });
  } catch (err) {
    if (err instanceof AuthError || (err instanceof HttpError && err.status < 500)) {
      return apiError(err);
    }
    if (isDbConnectionError(err)) {
      console.error('[api/workspace] Database unavailable:', err);
      return NextResponse.json(
        {
          dbConnected: false,
          error: 'Workspace storage is unavailable.',
        },
        { status: 503 }
      );
    }
    return apiError(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    await clearWorkspaceData();
    publishWorkspaceEvent(user.id, { resource: 'workspace' });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
