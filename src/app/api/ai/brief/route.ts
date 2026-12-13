import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { NextResponse } from 'next/server';
import { AiConfig, Note } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';

export async function POST(req: Request) {
  try {
    const { note } = (await req.json()) as {
      note: Note;
      aiConfig?: AiConfig;
    };
    const aiConfig = await getAiConfigFromDb();

    const transcriptBlock =
      note.transcript && note.transcript.length > 0
        ? `\n\nTranscript:\n${note.transcript.map((t) => `[${t.time}] ${t.speaker}: ${t.text}`).join('\n')}`
        : '';

    const systemOverride =
      'Summarize the provided note into 3 to 5 crisp bullet points covering key decisions, facts, and open questions. Return plain bullet lines starting with "- " without extra intro.';

    const res = await requestOpenAICompatible(
      aiConfig,
      'Extract key takeaways for this note.',
      `# ${note.title || 'Untitled'}\n${note.content}${transcriptBlock}`,
      systemOverride
    );

    if (!res.ok || !res.text) {
      return NextResponse.json(
        { error: res.error || 'Failed to generate brief.' },
        { status: res.status || 502 }
      );
    }

    const bullets = res.text
      .split('\n')
      .map((l) => l.replace(/^[-*•]\s+/, '').trim())
      .filter(Boolean);

    return NextResponse.json({ bullets });
  } catch {
    return NextResponse.json({ error: 'Invalid brief request.' }, { status: 400 });
  }
}
