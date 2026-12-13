import { NextResponse } from 'next/server';
import { AiConfig, Note } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';
import { answerQuestionLocally, generateNoteSummary } from '@/lib/ai/engine';

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      question: string;
      scope: 'note' | 'all';
      activeNote: Note | null;
      scopeNotes: Note[];
      aiConfig: AiConfig;
    };

    const contextText = (body.scopeNotes || [])
      .map((n, idx) => `[${idx + 1}] ${n.title}\n${n.content}`)
      .join('\n\n---\n\n');

    const remote = await requestOpenAICompatible(body.aiConfig, body.question, contextText);

    if (remote.ok && remote.text) {
      const citations = (body.scopeNotes || []).slice(0, 4).map((n, idx) => ({
        num: idx + 1,
        noteId: n.id,
        title: n.title || 'Untitled',
        snippet: generateNoteSummary(n)[0],
      }));
      return NextResponse.json({
        text: remote.text,
        citations,
        insertable: `\n\n## AI Note\n${remote.text}`,
        notice: null,
      });
    }

    const fallback = answerQuestionLocally(
      body.question,
      body.scopeNotes || [],
      body.activeNote,
      body.scope || 'note'
    );

    return NextResponse.json({
      ...fallback,
      notice: remote.notice ?? null,
    });
  } catch {
    return NextResponse.json({ error: 'Invalid AI chat request payload.' }, { status: 400 });
  }
}
