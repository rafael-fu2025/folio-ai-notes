import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { NextResponse } from 'next/server';
import { AiConfig, EnhanceBlock, Note } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';

export async function POST(req: Request) {
  try {
    const { note } = (await req.json()) as {
      note: Note;
      aiConfig?: AiConfig;
    };
    if (note?.isPrivate) {
      return NextResponse.json({ error: 'This note is privacy-locked and hidden from AI. Unlock it in the note header first.' }, { status: 403 });
    }
    const aiConfig = await getAiConfigFromDb();

    const transcriptBlock =
      note.transcript && note.transcript.length > 0
        ? `\n\nTranscript:\n${note.transcript.map((t) => `[${t.time}] ${t.speaker}: ${t.text}`).join('\n')}`
        : '';

    const systemOverride =
      'You are Folio Enhance, a Granola-style note enhancer. Given a user note (and optional transcript), produce concise Markdown additions that organize key decisions, fill missing context from the transcript, and list concrete action items as `- [ ] Task @Owner due:YYYY-MM-DD`. Return ONLY the Markdown additions to append—do not repeat the entire original note verbatim.';

    const res = await requestOpenAICompatible(
      aiConfig,
      'Enhance this note with structured takeaways, decisions, and action items.',
      `# ${note.title || 'Untitled'}\n${note.content}${transcriptBlock}`,
      systemOverride
    );

    if (!res.ok || !res.text) {
      return NextResponse.json(
        { error: res.error || 'AI enhancement failed.' },
        { status: res.status || 502 }
      );
    }

    const blocks: EnhanceBlock[] = [];
    const existingPreview = note.content.trim().split('\n').slice(0, 4).join('\n');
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
  } catch {
    return NextResponse.json({ error: 'Invalid enhance request.' }, { status: 400 });
  }
}
