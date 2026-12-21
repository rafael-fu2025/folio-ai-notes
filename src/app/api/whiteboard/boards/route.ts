import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  NotFoundError,
  ValidationError,
  apiError,
  assertSameOrigin,
  readJson,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';

export const dynamic = 'force-dynamic';

const boardNameSchema = z.string().trim().min(1, 'Board name is required.').max(80, 'Board name is too long.');

const boardCreateSchema = z.object({
  name: boardNameSchema,
});

interface WhiteboardBoardRow {
  id: string;
  name: string;
  created_at: Date | string;
}

function mapBoard(row: WhiteboardBoardRow) {
  return {
    id: row.id,
    name: row.name,
    createdAt: new Date(row.created_at).getTime(),
  };
}

export async function GET() {
  try {
    const user = await requireUser();
    await ensureDatabaseReady();
    const res = await getPool().query<WhiteboardBoardRow>(
      `SELECT id, name, created_at
       FROM whiteboard_boards
       WHERE user_id = $1
       ORDER BY created_at ASC`,
      [user.id]
    );
    return NextResponse.json({ boards: res.rows.map(mapBoard) });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    await ensureDatabaseReady();
    const body = await readJson(req, boardCreateSchema, 16 * 1024);
    const name = body.name.trim();
    if (!name) {
      throw new ValidationError('Board name is required.');
    }

    const res = await getPool().query<WhiteboardBoardRow>(
      `INSERT INTO whiteboard_boards (user_id, name)
       VALUES ($1, $2)
       ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id, name, created_at`,
      [user.id, name]
    );
    const row = res.rows[0];
    if (!row) {
      throw new ValidationError('Could not create board.');
    }
    return NextResponse.json({ board: mapBoard(row) }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    await ensureDatabaseReady();

    const { searchParams } = new URL(req.url);
    const rawName = searchParams.get('name');
    const parsed = boardNameSchema.safeParse(rawName ?? '');
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues[0]?.message || 'A valid board name is required.'
      );
    }
    const name = parsed.data;

    const res = await getPool().query<{ id: string }>(
      `DELETE FROM whiteboard_boards
       WHERE user_id = $1 AND name = $2
       RETURNING id`,
      [user.id, name]
    );
    if (!res.rows[0]) {
      throw new NotFoundError('Board not found.');
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
