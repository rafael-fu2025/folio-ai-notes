import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import { saveGlobalAiConfig } from '@/lib/workspaceRepo';
import {
  AI_CONFIG_MAX_REQUEST_BYTES,
  assertSameOrigin,
  apiError,
  readJson,
  ValidationError,
} from '@/lib/api';
import { aiConfigSchema } from '@/lib/validation';
import { maskAiConfig } from '@/lib/aiConfigMask';

export async function PUT(req: Request) {
  try {
    assertSameOrigin(req);
    await requireAdminUser();
    const body = await readJson(req, aiConfigSchema, AI_CONFIG_MAX_REQUEST_BYTES);
    if (body.endpointUrl?.trim() === 'configured-by-admin') {
      throw new ValidationError('Enter a valid endpoint URL.');
    }
    const saved = await saveGlobalAiConfig(body);
    return NextResponse.json({
      ok: true,
      aiConfig: maskAiConfig(saved, { includeEndpointUrl: true, includeLogoLibrary: true }),
    });
  } catch (err) {
    return apiError(err);
  }
}
