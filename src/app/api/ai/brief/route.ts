import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { applyRequestedModel } from '@/lib/modelOptions';
import { NextResponse } from 'next/server';
import { requestOpenAICompatible } from '@/lib/ai/provider';
import { runWithAiTelemetryContext } from '@/lib/ai/telemetry';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import { aiBriefSchema, type briefLayoutSchema } from '@/lib/validation';
import type { z } from 'zod';
import { loadOwnedNoteForAi } from '@/lib/ownership';
import { buildNoteContext } from '@/lib/ai/noteContext';
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { requireServiceUser } from '@/lib/serviceGuards';

type SummaryLayout = z.infer<typeof briefLayoutSchema>;

const LAYOUT_INSTRUCTIONS: Record<SummaryLayout, { system: string; user: string }> = {
  hybrid: {
    system:
      'You are Folio. Create a hybrid meeting summary that preserves the user’s rough typed bullets and fills in missing context, numbers, and decisions from the spoken transcript. Return 4 to 6 crisp bullet points starting with "- " without extra intro.',
    user: 'Build a hybrid summary merging typed notes and spoken context.',
  },
  checkin: {
    system:
      'You are Folio. Summarize this team check-in into 4 to 6 crisp bullets covering: Progress/Wins, Blockers, Decisions, and Next Steps with owners. Return plain bullet lines starting with "- " without extra intro.',
    user: 'Summarize this team check-in.',
  },
  lecture: {
    system:
      'You are Folio. Summarize this lecture or class into 4 to 6 crisp study bullets covering: Core Concepts, Key Definitions/Formulas, Important Examples, and Takeaways to Review. Return plain bullet lines starting with "- " without extra intro.',
    user: 'Summarize this lecture into study takeaways.',
  },
  interview: {
    system:
      'You are Folio. Summarize this interview into 4 to 6 crisp bullets covering: Candidate/Subject Background, Key Signals & Strengths, Notable Quotes/Concerns, and Overall Recommendation. Return plain bullet lines starting with "- " without extra intro.',
    user: 'Summarize this interview.',
  },
  executive: {
    system:
      'Summarize the provided note into 3 to 5 crisp bullet points covering key decisions, facts, and open questions. Return plain bullet lines starting with "- " without extra intro.',
    user: 'Extract key executive takeaways for this note.',
  },
};

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('ai');
    await enforceUserAndIpRateLimitAsync(req, user.id, 'ai-brief', { max: 60, windowMs: 60_000 });

    const body = await readJson(req, aiBriefSchema, 100_000);
    const layout: SummaryLayout = body.layout || 'executive';
    const spec = LAYOUT_INSTRUCTIONS[layout] || LAYOUT_INSTRUCTIONS.executive;

    const noteCtx = await loadOwnedNoteForAi(user.id, body.noteId);
    const aiConfig = applyRequestedModel(await getAiConfigFromDb(), body.model);

    const res = await runWithAiTelemetryContext({ userId: user.id, feature: 'brief' }, () => requestOpenAICompatible(
      aiConfig,
      spec.user,
      buildNoteContext(noteCtx),
      spec.system,
      undefined,
      undefined,
      { signal: req.signal }
    ));

    if (!res.ok || !res.text) {
      return NextResponse.json(
        { error: res.error || 'Failed to generate summary.' },
        { status: res.status || 502 }
      );
    }

    const bullets = res.text
      .split('\n')
      .map((l) => l.replace(/^[-*•]\s+/, '').trim())
      .filter(Boolean);

    return NextResponse.json({ bullets, layout });
  } catch (err) {
    return apiError(err);
  }
}
