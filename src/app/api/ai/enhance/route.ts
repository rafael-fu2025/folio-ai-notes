import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { applyRequestedModel } from '@/lib/modelOptions';
import { NextResponse } from 'next/server';
import { EnhanceBlock } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';
import { runWithAiTelemetryContext } from '@/lib/ai/telemetry';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import { aiEnhanceSchema } from '@/lib/validation';
import { loadOwnedNoteForAi } from '@/lib/ownership';
import { buildNoteContext } from '@/lib/ai/noteContext';
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { requireServiceUser } from '@/lib/serviceGuards';

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('ai');
    await enforceUserAndIpRateLimitAsync(req, user.id, 'ai-enhance', { max: 60, windowMs: 60_000 });

    const body = await readJson(req, aiEnhanceSchema, 100_000);
    const noteCtx = await loadOwnedNoteForAi(user.id, body.noteId);
    const aiConfig = applyRequestedModel(await getAiConfigFromDb(), body.model);

    const systemOverride =
      'You are Folio Enhance, a Granola-style note enhancer. Given a user note (and optional transcript), produce concise Markdown additions that organize key decisions, fill missing context from the transcript, and list concrete action items as `- [ ] Task @Owner due:YYYY-MM-DD`. Return ONLY the Markdown additions to append—do not repeat the entire original note verbatim.';

    const res = await runWithAiTelemetryContext({ userId: user.id, feature: 'enhance' }, () => requestOpenAICompatible(
      aiConfig,
      'Enhance this note with structured takeaways, decisions, and action items.',
      buildNoteContext(noteCtx),
      systemOverride,
      undefined,
      undefined,
      { signal: req.signal }
    ));

    if (!res.ok || !res.text) {
      return NextResponse.json(
        { error: res.error || 'AI enhancement failed.' },
        { status: res.status || 502 }
      );
    }

    const blocks: EnhanceBlock[] = [];
    const existingPreview = (noteCtx.note.content_md || '')
      .trim()
      .split('\n')
      .slice(0, 4)
      .join('\n');
    if (existingPreview) {
      blocks.push({
        id: `user-${Date.now()}`,
        kind: 'user',
        text: existingPreview,
      });
    }

    const sections = res.text
      .split(/\n(?=##\s)/)
      .map((s) => s.trim())
      .filter(Boolean);

    sections.forEach((sec, idx) => {
      blocks.push({
        id: `ai-${Date.now()}-${idx}`,
        kind: 'ai',
        text: sec,
      });
    });

    return NextResponse.json({ blocks });
  } catch (err) {
    return apiError(err);
  }
}
