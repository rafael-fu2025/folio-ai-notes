import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { hashPassword, normalizeRole, requireAdminUser } from '@/lib/auth';
import { normalizeTier } from '@/lib/tiers';

export async function POST(req: Request) {
  try {
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
    }

    await ensureDatabaseReady();
    const body = (await req.json()) as {
      email?: string;
      name?: string;
      password?: string;
      role?: string;
      tier?: string;
    };
    const email = (body.email || '').trim().toLowerCase();
    const password = body.password || '';
    const name = (body.name || '').trim() || email.split('@')[0] || 'User';
    const role = body.role === 'admin' ? 'admin' : 'member';
    const tier = normalizeTier(body.tier);

    if (!email || !email.includes('@')) {
      return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
    }
    if (password.length < 6) {
      return NextResponse.json({ error: 'Password must be at least 6 characters.' }, { status: 400 });
    }

    const pool = getPool();
    const existing = await pool.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [email]);
    if (existing.rows[0]) {
      return NextResponse.json({ error: 'An account with this email already exists.' }, { status: 409 });
    }

    const passwordHash = hashPassword(password);
    const created = await pool.query<{
      id: string;
      email: string;
      name: string;
      role: string;
      tier: string;
      created_at: Date;
    }>(
      `INSERT INTO users (email, name, password_hash, role, tier) VALUES ($1, $2, $3, $4, $5)
       RETURNING id, email, name, role, tier, created_at`,
      [email, name, passwordHash, role, tier]
    );

    const u = created.rows[0];
    return NextResponse.json(
      {
        user: {
          id: u.id,
          email: u.email,
          name: u.name,
          role: normalizeRole(u.role, u.email),
          tier: normalizeTier(u.tier),
          noteCount: 0,
          createdAt: new Date(u.created_at).getTime(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create user';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
