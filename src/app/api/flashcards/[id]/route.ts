import { NextResponse } from 'next/server';
import {
  NotFoundError,
  apiError,
  assertSameOrigin,
  parseUuidParam,
  readJson,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { flashcardRatingSchema } from '@/lib/validation';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

const MAX_INTERVAL_DAYS = 3650;
const MIN_EASE = 1.3;
const MAX_EASE = 3.0;

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireServiceUser('study');
    assertSameOrigin(req);
    const cardId = parseUuidParam((await context.params).id, 'id');
    const body = await readJson(req, flashcardRatingSchema, 16 * 1024);

    await ensureDatabaseReady();

    const updated = await withTransaction(async (client) => {
      const existing = await client.query<{ ease_factor: number; interval_days: number }>(
        `SELECT ease_factor, interval_days
         FROM flashcards
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [cardId, user.id]
      );
      const card = existing.rows[0];
      if (!card) {
        throw new NotFoundError('Flashcard not found.');
      }

      let ease = Number(card.ease_factor || 2.5);
      let interval = Number(card.interval_days || 1);
      if (!Number.isFinite(ease)) ease = 2.5;
      if (!Number.isFinite(interval)) interval = 1;

      if (body.rating === 'again') {
        interval = 1;
        ease = Math.max(MIN_EASE, ease - 0.2);
      } else if (body.rating === 'good') {
        interval = Math.max(1, Math.round(interval * ease));
      } else {
        ease = Math.min(MAX_EASE, ease + 0.15);
        interval = Math.max(2, Math.round(interval * ease * 1.3));
      }

      ease = Math.min(MAX_EASE, Math.max(MIN_EASE, ease));
      interval = Math.min(MAX_INTERVAL_DAYS, Math.max(1, interval));

      const nextReview = new Date(Date.now() + interval * 86_400_000);
      const upd = await client.query<{
        id: string;
        ease_factor: number;
        interval_days: number;
        next_review_at: Date;
      }>(
        `UPDATE flashcards
         SET ease_factor = $1, interval_days = $2, next_review_at = $3
         WHERE id = $4 AND user_id = $5
         RETURNING id, ease_factor, interval_days, next_review_at`,
        [ease, interval, nextReview.toISOString(), cardId, user.id]
      );
      return upd.rows[0];
    });

    return NextResponse.json({
      id: updated.id,
      easeFactor: Number(updated.ease_factor),
      intervalDays: Number(updated.interval_days),
      nextReviewAt: new Date(updated.next_review_at).getTime(),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireServiceUser('study');
    assertSameOrigin(req);
    const cardId = parseUuidParam((await context.params).id, 'id');

    await ensureDatabaseReady();
    const res = await getPool().query<{ id: string }>(
      `DELETE FROM flashcards
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [cardId, user.id]
    );
    if (!res.rows[0]) {
      throw new NotFoundError('Flashcard not found.');
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
