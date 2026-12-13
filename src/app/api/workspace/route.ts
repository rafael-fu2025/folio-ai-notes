import { NextResponse } from 'next/server';
import { clearWorkspaceData, loadWorkspace } from '@/lib/workspaceRepo';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const data = await loadWorkspace();
    return NextResponse.json({ dbConnected: true, ...data });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Database connection failed';
    return NextResponse.json(
      {
        dbConnected: false,
        error: `PostgreSQL unavailable: ${message}. Run "docker compose up -d db" and check DATABASE_URL.`,
      },
      { status: 503 }
    );
  }
}

export async function DELETE() {
  try {
    await clearWorkspaceData();
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to clear workspace';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
