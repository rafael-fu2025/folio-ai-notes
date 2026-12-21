import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import { saveGlobalAiConfig } from '@/lib/workspaceRepo';
import { assertSameOrigin, apiError, readJson } from '@/lib/api';
import { aiConfigSchema } from '@/lib/validation';
import { maskAiConfig } from '@/lib/aiConfigMask';

export async function PUT(req: Request) {
  try {
    assertSameOrigin(req);
    await requireAdminUser();
    const body = await readJson(req, aiConfigSchema);
    const saved = await saveGlobalAiConfig(body);
    return NextResponse.json(maskAiConfig(saved, { includeEndpointUrl: true }));
  } catch (err) {
    return apiError(err);
  }
}
