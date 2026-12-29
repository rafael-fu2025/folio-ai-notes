import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { applyRequestedModel } from '@/lib/modelOptions';
import { NextResponse } from 'next/server';
import { requestOpenAICompatible } from '@/lib/ai/provider';
import { runWithAiTelemetryContext } from '@/lib/ai/telemetry';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import { aiRecipeRunSchema } from '@/lib/validation';
import { loadOwnedNoteForAi } from '@/lib/ownership';
import { buildNoteContext } from '@/lib/ai/noteContext';
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { requireServiceUser } from '@/lib/serviceGuards';

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('ai');
    await enforceUserAndIpRateLimitAsync(req, user.id, 'ai-recipe', { max: 60, windowMs: 60_000 });

    const body = await readJson(req, aiRecipeRunSchema, 100_000);
    const noteCtx = await loadOwnedNoteForAi(user.id, body.noteId);
    const aiConfig = applyRequestedModel(await getAiConfigFromDb(), body.model);

    const remote = await runWithAiTelemetryContext({ userId: user.id, feature: 'recipe' }, () => requestOpenAICompatible(
      aiConfig,
      body.recipe.prompt,
      buildNoteContext(noteCtx),
      undefined,
      undefined,
      undefined,
      { signal: req.signal }
    ));

    if (!remote.ok || !remote.text) {
      return NextResponse.json(
        { error: remote.error || 'AI endpoint failed.' },
        { status: remote.status || 502 }
      );
    }

    return NextResponse.json({ text: remote.text });
  } catch (err) {
    return apiError(err);
  }
}
