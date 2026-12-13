import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { createSession, hashPassword, isAdminRole, normalizeRole, SESSION_COOKIE } from '@/lib/auth';

export async function POST(req: Request) {
  try {
    await ensureDatabaseReady();
    const body = (await req.json()) as { email?: string; password?: string; name?: string };
    const email = (body.email || '').trim().toLowerCase();
    const password = body.password || '';
    const name = (body.name || '').trim() || email.split('@')[0] || 'User';

    if (!email || !email.includes('@')) {
      return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
    }
    if (password.length < 6) {
      return NextResponse.json(
        { error: 'Password must be at least 6 characters.' },
        { status: 400 }
      );
    }

    const pool = getPool();
    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE email = $1`,
      [email]
    );
    if (existing.rows[0]) {
      return NextResponse.json(
        { error: 'An account with this email already exists.' },
        { status: 409 }
      );
    }

    const countRes = await pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM users`);
    const isFirstUser = Number(countRes.rows[0]?.total || 0) === 0;
    const initialRole = normalizeRole(isFirstUser ? 'owner' : 'member', email);

    const passwordHash = hashPassword(password);
    const created = await pool.query<{ id: string; email: string; name: string; role: string }>(
      `INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, email, name, role`,
      [email, name, passwordHash, initialRole]
    );
    const user = created.rows[0];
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
    const msg = err instanceof Error ? err.message : 'Registration failed';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
