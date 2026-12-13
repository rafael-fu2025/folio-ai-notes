import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { NextResponse } from 'next/server';
import { AiConfig, Note } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';

type SummaryLayout = 'hybrid' | 'checkin' | 'lecture' | 'interview' | 'executive';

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
    const { note, layout = 'executive' } = (await req.json()) as {
      note: Note;
      layout?: SummaryLayout;
      aiConfig?: AiConfig;
    };

    if (note?.isPrivate) {
      return NextResponse.json(
        { error: 'This note is privacy-locked and hidden from AI. Unlock it in the note header to summarize.' },
        { status: 403 }
      );
    }

    const aiConfig = await getAiConfigFromDb();
    const spec = LAYOUT_INSTRUCTIONS[layout] || LAYOUT_INSTRUCTIONS.executive;

    const transcriptBlock =
      note.transcript && note.transcript.length > 0
        ? `\n\nTranscript:\n${note.transcript.map((t) => `[${t.time}] ${t.speaker}: ${t.text}`).join('\n')}`
        : '';

    const res = await requestOpenAICompatible(
      aiConfig,
      spec.user,
      `# ${note.title || 'Untitled'}\n${note.content}${transcriptBlock}`,
      spec.system
    );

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
  } catch {
    return NextResponse.json({ error: 'Invalid summary request.' }, { status: 400 });
  }
}
