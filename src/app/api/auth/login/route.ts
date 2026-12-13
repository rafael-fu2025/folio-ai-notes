import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { createSession, isAdminRole, normalizeRole, SESSION_COOKIE, verifyPassword } from '@/lib/auth';

export async function POST(req: Request) {
  try {
    await ensureDatabaseReady();
    const body = (await req.json()) as { email?: string; password?: string };
    const email = (body.email || '').trim().toLowerCase();
    const password = body.password || '';

    if (!email || !password) {
      return NextResponse.json({ error: 'Email and password are required.' }, { status: 400 });
    }

    const pool = getPool();
    const found = await pool.query<{
      id: string;
      email: string;
      name: string;
      role: string;
      password_hash: string;
    }>(`SELECT id, email, name, role, password_hash FROM users WHERE email = $1`, [email]);

    const user = found.rows[0];
    if (!user || !verifyPassword(password, user.password_hash)) {
      return NextResponse.json({ error: 'Invalid email or password.' }, { status: 401 });
    }

    const role = normalizeRole(user.role, user.email);
    const token = await createSession(user.id);
    const res = NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role,
        isAdmin: isAdminRole(role),
        isDefaultLocal: false,
      },
    });
    res.cookies.set(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    });
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Sign in failed';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
