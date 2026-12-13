import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import { saveGlobalAiConfig } from '@/lib/workspaceRepo';
import { AiConfig } from '@/lib/types';

export async function PUT(req: Request) {
  try {
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json(
        { error: 'Only workspace administrators can configure AI settings.' },
        { status: 403 }
      );
    }
    const body = (await req.json()) as AiConfig;
    const saved = await saveGlobalAiConfig(body);
    return NextResponse.json(saved);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save AI settings';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
