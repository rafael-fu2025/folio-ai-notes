import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import { saveGlobalAiConfig } from '@/lib/workspaceRepo';
import { AI_CONFIG_MAX_REQUEST_BYTES, assertSameOrigin, apiError, readJson } from '@/lib/api';
import { aiConfigSchema } from '@/lib/validation';
import { maskAiConfig } from '@/lib/aiConfigMask';

export async function PUT(req: Request) {
  try {
    assertSameOrigin(req);
    await requireAdminUser();
    const body = await readJson(req, aiConfigSchema, AI_CONFIG_MAX_REQUEST_BYTES);
    const saved = await saveGlobalAiConfig(body);
    return NextResponse.json(
      maskAiConfig(saved, { includeEndpointUrl: true, includeLogoLibrary: true })
    );
  } catch (err) {
    return apiError(err);
  }
}
