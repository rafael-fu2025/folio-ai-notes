import { NextResponse, type NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { deleteSessionByToken, SESSION_COOKIE, sessionCookieOptions } from '@/lib/auth';
import { assertSameOrigin, apiError } from '@/lib/api';

export const dynamic = 'force-dynamic';

async function readCookieToken(req: Request): Promise<string | null> {
  const nextReq = req as unknown as NextRequest;
  const fromRequest = nextReq.cookies?.get?.(SESSION_COOKIE)?.value;
  if (fromRequest) return fromRequest;
  try {
    const store = await cookies();
    return store.get(SESSION_COOKIE)?.value || null;
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const token = await readCookieToken(req);
    if (token) {
      try {
        await deleteSessionByToken(token);
      } catch (err) {
        console.warn(
          '[auth/logout] Failed to delete session:',
          err instanceof Error ? err.message : err
        );
      }
    }

    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, '', {
      ...sessionCookieOptions(0),
      maxAge: 0,
      expires: new Date(0),
    });
    return res;
  } catch (err) {
    return apiError(err);
  }
}
