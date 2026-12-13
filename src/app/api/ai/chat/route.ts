import { NextResponse } from 'next/server';
import { AiConfig, Note } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';

function buildSnippet(content: string): string {
  const clean = content
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/[`*>[\]]/g, '')
    .trim();
  return clean.slice(0, 160) || 'Empty note';
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      question: string;
      scope: 'note' | 'all';
      scopeNotes: Note[];
      aiConfig: AiConfig;
    };

    const question = (body.question || '').trim();
    if (!question) {
      return NextResponse.json({ error: 'Question cannot be empty.' }, { status: 400 });
    }

    const scopeNotes = Array.isArray(body.scopeNotes) ? body.scopeNotes : [];
    const contextText = scopeNotes
      .map((n, idx) => {
        const transcriptBlock =
          n.transcript && n.transcript.length > 0
            ? `\nTranscript:\n${n.transcript.map((t) => `[${t.time}] ${t.speaker}: ${t.text}`).join('\n')}`
            : '';
        return `[${idx + 1}] ${n.title || 'Untitled'} (${n.type}, ${n.folder})\n${n.content}${transcriptBlock}`;
      })
      .join('\n\n---\n\n');

    const remote = await requestOpenAICompatible(body.aiConfig, question, contextText);
    if (!remote.ok || !remote.text) {
      return NextResponse.json(
        { error: remote.error || 'AI endpoint failed.' },
        { status: remote.status || 502 }
      );
    }

    // Extract actually cited numbers [1], [2]... if present; otherwise list referenced scope notes
    const citedNums = new Set<number>();
    const matches = remote.text.match(/\[(\d+)\]/g) || [];
    for (const m of matches) {
      const n = Number(m.slice(1, -1));
      if (n >= 1 && n <= scopeNotes.length) citedNums.add(n);
    }

    const citations = Array.from(citedNums)
      .sort((a, b) => a - b)
      .map((num) => {
        const note = scopeNotes[num - 1];
        return {
          num,
          noteId: note.id,
          title: note.title || 'Untitled',
          snippet: buildSnippet(note.content),
        };
      });

    return NextResponse.json({
      text: remote.text,
      citations,
      insertable: `\n\n## AI Note\n${remote.text}`,
    });
  } catch {
    return NextResponse.json({ error: 'Invalid AI chat request payload.' }, { status: 400 });
  }
}
