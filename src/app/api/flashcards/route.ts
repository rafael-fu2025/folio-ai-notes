import { NextResponse } from 'next/server';
import {
  apiError,
  assertSameOrigin,
  parseIntParam,
  readJson,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { assertNoteOwnedOrNull } from '@/lib/ownership';
import { flashcardCreateSchema } from '@/lib/validation';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

interface FlashcardRow {
  id: string;
  note_id: string | null;
  note_title?: string | null;
  front: string;
  back: string;
  ease_factor: number;
  interval_days: number;
  next_review_at: Date;
  created_at: Date;
}

function mapFlashcard(r: FlashcardRow) {
  return {
    id: r.id,
    noteId: r.note_id,
    ...(r.note_title ? { noteTitle: r.note_title } : {}),
    front: r.front,
    back: r.back,
    easeFactor: Number(r.ease_factor || 2.5),
    intervalDays: Number(r.interval_days || 1),
    nextReviewAt: new Date(r.next_review_at).getTime(),
    createdAt: new Date(r.created_at).getTime(),
  };
}

export async function GET(req: Request) {
  try {
    const user = await requireServiceUser('study');
    await ensureDatabaseReady();

    const { searchParams } = new URL(req.url);
    const limit = parseIntParam(searchParams.get('limit'), {
      name: 'limit',
      min: 1,
      max: 500,
      defaultValue: 100,
    });
    const offset = parseIntParam(searchParams.get('offset'), {
      name: 'offset',
      min: 0,
      max: 1_000_000,
      defaultValue: 0,
    });

    const res = await getPool().query<FlashcardRow>(
      `SELECT f.id, f.note_id, n.title AS note_title, f.front, f.back,
              f.ease_factor, f.interval_days, f.next_review_at, f.created_at
       FROM flashcards f
       LEFT JOIN notes n ON n.id = f.note_id AND n.user_id = f.user_id
       WHERE f.user_id = $1
         AND (f.note_id IS NULL OR (n.is_private = false AND n.is_archived = false))
       ORDER BY f.next_review_at ASC, f.created_at DESC
       LIMIT $2 OFFSET $3`,
      [user.id, limit, offset]
    );

    return NextResponse.json({ cards: res.rows.map(mapFlashcard) });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireServiceUser('study');
    assertSameOrigin(req);
    await ensureDatabaseReady();

    const body = await readJson(req, flashcardCreateSchema, 2 * 1024 * 1024);

    let noteId: string | null = null;
    let pairs: Array<{ front: string; back: string }>;

    if ('cards' in body) {
      noteId = body.noteId ?? null;
      pairs = body.cards.map((c) => ({ front: c.front.trim(), back: c.back.trim() }));
    } else {
      noteId = body.noteId ?? null;
      pairs = [{ front: body.front.trim(), back: body.back.trim() }];
    }

    if (noteId) {
      // Throws 404 when the note is missing or belongs to another user.
      await assertNoteOwnedOrNull(getPool(), user.id, noteId);
    }

    const created = await withTransaction(async (client) => {
      const out = [];
      for (const pair of pairs) {
        const res = await client.query<FlashcardRow>(
          `INSERT INTO flashcards (user_id, note_id, front, back)
           VALUES ($1, $2, $3, $4)
           RETURNING id, note_id, front, back, ease_factor, interval_days, next_review_at, created_at`,
          [user.id, noteId, pair.front, pair.back]
        );
        out.push(mapFlashcard(res.rows[0]));
      }
      return out;
    });

    return NextResponse.json({ cards: created }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
