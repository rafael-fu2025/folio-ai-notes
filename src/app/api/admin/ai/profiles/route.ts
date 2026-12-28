import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import { listAiProviderProfiles, saveAiProviderProfile } from '@/lib/workspaceRepo';
import {
  AI_CONFIG_MAX_REQUEST_BYTES,
  assertSameOrigin,
  apiError,
  NotFoundError,
  readJson,
} from '@/lib/api';
import { aiProfileSchema } from '@/lib/validation';
import { maskAiConfig, maskAiProviderProfile } from '@/lib/aiConfigMask';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await requireAdminUser();
    const profiles = await listAiProviderProfiles();
    return NextResponse.json({
      profiles: profiles.map((profile) =>
        maskAiProviderProfile(profile, { includeEndpointUrl: true })
      ),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    await requireAdminUser();
    const body = await readJson(req, aiProfileSchema, AI_CONFIG_MAX_REQUEST_BYTES);

    let result;
    try {
      result = await saveAiProviderProfile({
        id: body.id ?? null,
        name: body.name,
        config: body.aiConfig,
        activate: Boolean(body.activate),
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'Saved provider profile not found.') {
        throw new NotFoundError('Saved provider profile not found.');
      }
      throw err;
    }

    const profiles = await listAiProviderProfiles();
    return NextResponse.json({
      ok: true,
      profile: maskAiProviderProfile(result.profile, { includeEndpointUrl: true }),
      aiConfig: result.aiConfig
        ? maskAiConfig(result.aiConfig, { includeEndpointUrl: true, includeLogoLibrary: true })
        : undefined,
      logoLibrary: result.logoLibrary,
      profiles: profiles.map((profile) =>
        maskAiProviderProfile(profile, { includeEndpointUrl: true })
      ),
    });
  } catch (err) {
    return apiError(err);
  }
}
