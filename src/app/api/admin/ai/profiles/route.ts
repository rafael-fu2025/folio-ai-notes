import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import { listAiProviderProfiles, saveAiProviderProfile } from '@/lib/workspaceRepo';
import { AiConfig } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
    }
    const profiles = await listAiProviderProfiles();
    return NextResponse.json({ profiles });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to load saved provider profiles.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
    }
    const body = (await req.json()) as {
      id?: string | null;
      name?: string;
      aiConfig?: AiConfig;
      activate?: boolean;
    };
    if (!body.name?.trim() || !body.aiConfig) {
      return NextResponse.json(
        { error: 'Provider profile name and configuration are required.' },
        { status: 400 }
      );
    }
    const result = await saveAiProviderProfile({
      id: body.id || null,
      name: body.name,
      config: body.aiConfig,
      activate: Boolean(body.activate),
    });
    const profiles = await listAiProviderProfiles();
    return NextResponse.json({
      ok: true,
      profile: result.profile,
      aiConfig: result.aiConfig,
      profiles,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save provider profile.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
