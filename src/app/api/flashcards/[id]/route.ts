import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

export async function PATCH(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    const { rating } = (await req.json()) as { rating: 'again' | 'good' | 'easy' };

    const pool = getPool();
    const existing = await pool.query<{ ease_factor: number; interval_days: number }>(
      `SELECT ease_factor, interval_days FROM flashcards WHERE id = $1 AND user_id = $2`,
      [context.params.id, userId]
    );
    const card = existing.rows[0];
    if (!card) {
      return NextResponse.json({ error: 'Flashcard not found.' }, { status: 404 });
    }

    let ease = Number(card.ease_factor || 2.5);
    let interval = Number(card.interval_days || 1);

    if (rating === 'again') {
      interval = 1;
      ease = Math.max(1.3, ease - 0.2);
    } else if (rating === 'good') {
      interval = Math.max(1, Math.round(interval * ease));
    } else {
      ease = Math.min(3.0, ease + 0.15);
      interval = Math.max(2, Math.round(interval * ease * 1.3));
    }

    const nextReview = new Date(Date.now() + interval * 86400 * 1000);
    const updated = await pool.query<{
      id: string;
      ease_factor: number;
      interval_days: number;
      next_review_at: Date;
    }>(
      `UPDATE flashcards
       SET ease_factor = $1, interval_days = $2, next_review_at = $3
       WHERE id = $4 AND user_id = $5
       RETURNING id, ease_factor, interval_days, next_review_at`,
      [ease, interval, nextReview.toISOString(), context.params.id, userId]
    );

    const r = updated.rows[0];
    return NextResponse.json({
      id: r.id,
      easeFactor: Number(r.ease_factor),
      intervalDays: Number(r.interval_days),
      nextReviewAt: new Date(r.next_review_at).getTime(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update flashcard';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    const userId = await getCurrentUserId();
    await ensureDatabaseReady();
    await getPool().query(
      `DELETE FROM flashcards WHERE id = $1 AND user_id = $2`,
      [context.params.id, userId]
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to delete flashcard';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
