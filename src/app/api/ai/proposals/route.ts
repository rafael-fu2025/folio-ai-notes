import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { NextResponse } from 'next/server';
import { ActionProposal, AiConfig, Note } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';
import { withTransaction } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

interface RawProposal {
  target?: string;
  title?: string;
  payload?: string;
}

export async function POST(req: Request) {
  try {
    const userId = await getCurrentUserId();
    const { note } = (await req.json()) as {
      note: Note;
      aiConfig?: AiConfig;
    };
    if (note?.isPrivate) {
      return NextResponse.json({ error: 'This note is privacy-locked and hidden from AI. Unlock it in the note header first.' }, { status: 403 });
    }
    const aiConfig = await getAiConfigFromDb();

    const systemOverride =
      'You are Folio Action Planner. Read the note and return a JSON array of 1 to 3 concrete follow-up action proposals (such as a follow-up Email, Slack update, Calendar invite, or Linear/Jira ticket). Return ONLY valid JSON matching: [{"target":"Email|Slack|Calendar|Ticket","title":"Short title","payload":"Ready-to-send body or details"}]. No markdown fences or commentary.';

    const res = await requestOpenAICompatible(
      aiConfig,
      'Draft concrete follow-up action proposals from this note.',
      `# ${note.title || 'Untitled'}\n${note.content}`,
      systemOverride
    );

    if (!res.ok || !res.text) {
      return NextResponse.json(
        { error: res.error || 'Failed to draft proposals.' },
        { status: res.status || 502 }
      );
    }

    const cleaned = res.text
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    let parsed: RawProposal[] = [];
    try {
      const json = JSON.parse(cleaned);
      if (Array.isArray(json)) parsed = json as RawProposal[];
    } catch {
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
        const target = (item.target || 'Draft').trim();
        const title = (item.title || 'Follow-up Action').trim();
        const payloadText = (item.payload || '').trim();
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
          [userId, note.id, target, title, JSON.stringify({ text: payloadText })]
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

    return NextResponse.json({ proposals: saved }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to generate proposals';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
