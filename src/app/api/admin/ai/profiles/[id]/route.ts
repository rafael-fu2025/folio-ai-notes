import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import {
  activateAiProviderProfile,
  deleteAiProviderProfile,
  listAiProviderProfiles,
} from '@/lib/workspaceRepo';

export const dynamic = 'force-dynamic';

export async function POST(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
    }
    const aiConfig = await activateAiProviderProfile(context.params.id);
    if (!aiConfig) {
      return NextResponse.json({ error: 'Saved provider profile not found.' }, { status: 404 });
    }
    const profiles = await listAiProviderProfiles();
    return NextResponse.json({ ok: true, aiConfig, profiles });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to switch AI provider profile.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  context: { params: { id: string } }
) {
  try {
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
    }
    const deleted = await deleteAiProviderProfile(context.params.id);
    if (!deleted) {
      return NextResponse.json({ error: 'Saved provider profile not found.' }, { status: 404 });
    }
    const profiles = await listAiProviderProfiles();
    return NextResponse.json({ ok: true, profiles });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to delete AI provider profile.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
