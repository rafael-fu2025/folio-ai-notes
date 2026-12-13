import { NextResponse } from 'next/server';
import { DEFAULT_USER_ID, ensureDatabaseReady, getPool } from '@/lib/db';

export async function POST(req: Request) {
  try {
    await ensureDatabaseReady();
    const { name, prompt } = (await req.json()) as { name?: string; prompt?: string };
    const cleanName = (name || '').trim();
    const cleanPrompt = (prompt || '').trim();
    if (!cleanName || !cleanPrompt) {
      return NextResponse.json({ error: 'Recipe name and prompt are required.' }, { status: 400 });
    }
    const res = await getPool().query<{ id: string; name: string; prompt: string }>(
      `INSERT INTO ai_recipes (user_id, name, prompt)
       VALUES ($1, $2, $3)
       RETURNING id, name, prompt`,
      [DEFAULT_USER_ID, cleanName, cleanPrompt]
    );
    return NextResponse.json(res.rows[0], { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create recipe';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
