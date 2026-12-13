import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    const res = await getPool().query<{
      id: string;
      note_id: string | null;
      front: string;
      back: string;
      ease_factor: number;
      interval_days: number;
      next_review_at: Date;
      created_at: Date;
    }>(
      `SELECT id, note_id, front, back, ease_factor, interval_days, next_review_at, created_at
       FROM flashcards
       WHERE user_id = $1
       ORDER BY next_review_at ASC, created_at DESC`,
      [userId]
    );

    return NextResponse.json({
      cards: res.rows.map((r) => ({
        id: r.id,
        noteId: r.note_id,
        front: r.front,
        back: r.back,
        easeFactor: Number(r.ease_factor || 2.5),
        intervalDays: Number(r.interval_days || 1),
        nextReviewAt: new Date(r.next_review_at).getTime(),
        createdAt: new Date(r.created_at).getTime(),
      })),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to load flashcards';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    const body = (await req.json()) as {
      noteId?: string | null;
      front?: string;
      back?: string;
      cards?: Array<{ front: string; back: string }>;
    };

    const items = Array.isArray(body.cards)
      ? body.cards.filter((c) => c.front?.trim() && c.back?.trim())
      : body.front?.trim() && body.back?.trim()
      ? [{ front: body.front.trim(), back: body.back.trim() }]
      : [];

    if (!items.length) {
      return NextResponse.json({ error: 'Provide a front and back for each flashcard.' }, { status: 400 });
    }

    const pool = getPool();
    const created = [];
    for (const item of items) {
      const res = await pool.query<{
        id: string;
        note_id: string | null;
        front: string;
        back: string;
        ease_factor: number;
        interval_days: number;
        next_review_at: Date;
        created_at: Date;
      }>(
        `INSERT INTO flashcards (user_id, note_id, front, back)
         VALUES ($1, $2, $3, $4)
         RETURNING id, note_id, front, back, ease_factor, interval_days, next_review_at, created_at`,
        [userId, body.noteId || null, item.front.trim(), item.back.trim()]
      );
      const r = res.rows[0];
      created.push({
        id: r.id,
        noteId: r.note_id,
        front: r.front,
        back: r.back,
        easeFactor: Number(r.ease_factor || 2.5),
        intervalDays: Number(r.interval_days || 1),
        nextReviewAt: new Date(r.next_review_at).getTime(),
        createdAt: new Date(r.created_at).getTime(),
      });
    }

    return NextResponse.json({ cards: created }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save flashcards';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
