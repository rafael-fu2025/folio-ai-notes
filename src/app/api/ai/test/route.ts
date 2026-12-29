import { requireAdminUser } from '@/lib/auth';
import { NextResponse } from 'next/server';
import { requestOpenAICompatible } from '@/lib/ai/provider';
import { runWithAiTelemetryContext } from '@/lib/ai/telemetry';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { mergeAiConfigSecrets, AiConfigMergeInput } from '@/lib/aiConfigMask';
import { getAvailableModelOptions, modelDisplayLabel } from '@/lib/modelOptions';
import { AI_CONFIG_MAX_REQUEST_BYTES, apiError, assertSameOrigin, readJson } from '@/lib/api';
import { aiConfigSchema } from '@/lib/validation';
import { validateAiEndpoint, UnsafeUrlError } from '@/lib/safeFetch';
import { enforceRateLimitAsync } from '@/lib/rateLimit';
import { z } from 'zod';

const testBodySchema = z
  .object({ aiConfig: aiConfigSchema.optional() })
  .passthrough();

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    await enforceRateLimitAsync(req, 'ai-test', { max: 30, windowMs: 60_000 });

    const parsedBody = await readJson(req, testBodySchema, AI_CONFIG_MAX_REQUEST_BYTES);
    const existing = await getAiConfigFromDb();
    const incoming = (parsedBody.aiConfig || parsedBody) as AiConfigMergeInput;
    const merged = mergeAiConfigSecrets(incoming, existing);
    const provider = merged.provider === 'local' ? 'local' : 'custom';

    if (!merged.endpointUrl?.trim() || merged.endpointUrl.trim() === 'configured-by-admin') {
      return NextResponse.json(
        { ok: false, message: 'Enter an OpenAI-compatible endpoint URL first.' },
        { status: 400 }
      );
    }

    try {
      await validateAiEndpoint(merged.endpointUrl, provider);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        return NextResponse.json(
          { ok: false, message: 'Endpoint URL is not allowed.' },
          { status: 400 }
        );
      }
      throw err;
    }

    const res = await runWithAiTelemetryContext({ userId: admin.id, feature: 'admin-test' }, () =>
      requestOpenAICompatible(
        merged,
        'Reply with OK.',
        'Connection health check',
        undefined,
        undefined,
        undefined,
        { timeoutMs: 45_000 }
      )
    );
    if (res.ok) {
      // Never echo the raw model id back to the admin UI — use its display name.
      const options = getAvailableModelOptions(merged);
      const label = modelDisplayLabel(options, merged.model, 'the model');
      return NextResponse.json({
        ok: true,
        message: `Connected to ${label}: "${(res.text || 'OK').slice(0, 80)}"`,
      });
    }
    return NextResponse.json({
      ok: false,
      message: res.error || 'Endpoint unreachable.',
    });
  } catch (err) {
    return apiError(err);
  }
}
