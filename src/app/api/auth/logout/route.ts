import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { deleteSessionByToken, SESSION_COOKIE } from '@/lib/auth';

export async function POST() {
  try {
    const token = cookies().get(SESSION_COOKIE)?.value;
    if (token) {
      await deleteSessionByToken(token).catch(() => {});
    }
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, '', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
    return res;
  } catch {
    return NextResponse.json({ ok: true });
  }
}
