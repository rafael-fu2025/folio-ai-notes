import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { applyRequestedModel } from '@/lib/modelOptions';
import { NextResponse } from 'next/server';
import { ActionProposal } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';
import { runWithAiTelemetryContext } from '@/lib/ai/telemetry';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import { aiProposalsSchema } from '@/lib/validation';
import { loadOwnedNoteForAi } from '@/lib/ownership';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const user = await requireUser();
    await ensureDatabaseReady();
    const res = await getPool().query<{
      id: string;
      note_id: string;
      target_app: string;
      title: string;
      payload: unknown;
      status: 'pending' | 'approved' | 'dismissed';
      created_at: Date;
    }>(
      `SELECT id, note_id, target_app, title, payload, status, created_at
       FROM action_proposals
       WHERE user_id = $1 AND status != 'dismissed'
       ORDER BY created_at DESC`,
      [user.id]
    );
    const proposals: ActionProposal[] = res.rows.map((r) => ({
      id: r.id,
      noteId: r.note_id,
      target: r.target_app,
      title: r.title,
      payload:
        typeof r.payload === 'string'
          ? r.payload
          : typeof (r.payload as { text?: string } | null)?.text === 'string'
          ? (r.payload as { text: string }).text
          : JSON.stringify(r.payload, null, 2),
      status: r.status,
      createdAt: new Date(r.created_at).getTime(),
    }));
    return NextResponse.json({ proposals });
  } catch (err) {
    return apiError(err);
  }
}

interface RawProposal {
  target?: unknown;
  title?: unknown;
  payload?: unknown;
}

function asTrimmedString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('ai');
    await enforceUserAndIpRateLimitAsync(req, user.id, 'ai-proposals', { max: 30, windowMs: 60_000 });

    const body = await readJson(req, aiProposalsSchema, 100_000);
    const clientId = req.headers.get('x-folio-client-id') || undefined;

    const noteCtx = await loadOwnedNoteForAi(user.id, body.noteId);
    const note = noteCtx.note;
    const aiConfig = applyRequestedModel(await getAiConfigFromDb(), body.model);

    const systemOverride =
      'You are Folio Action Planner. Read the note and return a JSON array of 1 to 3 concrete follow-up action proposals (such as a follow-up Email, Slack update, Calendar invite, or Linear/Jira ticket). Return ONLY valid JSON matching: [{"target":"Email|Slack|Calendar|Ticket","title":"Short title","payload":"Ready-to-send body or details"}]. No markdown fences or commentary.';

    const res = await runWithAiTelemetryContext({ userId: user.id, feature: 'proposals' }, () => requestOpenAICompatible(
      aiConfig,
      'Draft concrete follow-up action proposals from this note.',
      `# ${note.title || 'Untitled'}\n${note.content_md || ''}`,
      systemOverride,
      undefined,
      undefined,
      { signal: req.signal }
    ));

    if (!res.ok || !res.text) {
      return NextResponse.json(
        { error: res.error || 'Failed to draft proposals.' },
        { status: res.status || 502 }
      );
    }

    const cleaned = res.text
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();

    let parsed: RawProposal[] = [];
    try {
      const json = JSON.parse(cleaned);
      if (Array.isArray(json)) parsed = json as RawProposal[];
    } catch {
      parsed = [];
    }
    if (parsed.length === 0) {
      parsed = [
        {
          target: 'Draft',
          title: `Follow-up for ${note.title || 'Untitled'}`,
          payload: res.text,
        },
      ];
    }

    const saved = await withTransaction<ActionProposal[]>(async (client) => {
      const out: ActionProposal[] = [];
      for (const item of parsed.slice(0, 5)) {
        if (!item || typeof item !== 'object') continue;
        const target = asTrimmedString(item.target, 'Draft').slice(0, 120);
        const title = asTrimmedString(item.title, 'Follow-up Action').slice(0, 500);
        const payloadText = asTrimmedString(item.payload, '');
        if (!payloadText) continue;

        const rowRes = await client.query<{
          id: string;
          note_id: string;
          target_app: string;
          title: string;
          status: 'pending' | 'approved' | 'dismissed';
          created_at: Date;
        }>(
          `INSERT INTO action_proposals (user_id, note_id, target_app, title, payload, status)
           VALUES ($1, $2, $3, $4, $5::jsonb, 'pending')
           RETURNING id, note_id, target_app, title, status, created_at`,
          [user.id, note.id, target, title, JSON.stringify({ text: payloadText })]
        );
        const r = rowRes.rows[0];
        out.push({
          id: r.id,
          noteId: r.note_id,
          target: r.target_app,
          title: r.title,
          payload: payloadText,
          status: r.status,
          createdAt: new Date(r.created_at).getTime(),
        });
      }
      return out;
    });

    if (saved.length > 0) {
      publishWorkspaceEvent(user.id, { resource: 'proposal', clientId });
    }

    return NextResponse.json({ proposals: saved }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
