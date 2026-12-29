import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import {
  activateAiProviderProfile,
  deleteAiProviderProfile,
  listAiProviderProfiles,
} from '@/lib/workspaceRepo';
import { assertSameOrigin, apiError, NotFoundError, parseUuidParam } from '@/lib/api';
import { maskAiConfig, maskAiProviderProfile } from '@/lib/aiConfigMask';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(req);
    await requireAdminUser();
    const profileId = parseUuidParam((await context.params).id);
    const aiConfig = await activateAiProviderProfile(profileId);
    if (!aiConfig) {
      throw new NotFoundError('Saved provider profile not found.');
    }
    const profiles = await listAiProviderProfiles();
    return NextResponse.json({
      ok: true,
      aiConfig: maskAiConfig(aiConfig, { includeEndpointUrl: true, includeLogoLibrary: true }),
      logoLibrary: aiConfig.logoLibrary ?? [],
      profiles: profiles.map((profile) =>
        maskAiProviderProfile(profile, { includeEndpointUrl: true })
      ),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(req);
    await requireAdminUser();
    const profileId = parseUuidParam((await context.params).id);
    const deleted = await deleteAiProviderProfile(profileId);
    if (!deleted) {
      throw new NotFoundError('Saved provider profile not found.');
    }
    const profiles = await listAiProviderProfiles();
    return NextResponse.json({
      ok: true,
      profiles: profiles.map((profile) =>
        maskAiProviderProfile(profile, { includeEndpointUrl: true })
      ),
    });
  } catch (err) {
    return apiError(err);
  }
}
