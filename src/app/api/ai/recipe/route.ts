import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { NextResponse } from 'next/server';
import { AiConfig, AiRecipe, Note } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';

export async function POST(req: Request) {
  try {
    const { recipe, note } = (await req.json()) as {
      recipe: AiRecipe;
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

    const remote = await requestOpenAICompatible(
      aiConfig,
      recipe.prompt,
      `# ${note.title || 'Untitled'}\n${note.content}${transcriptBlock}`
    );

    if (!remote.ok || !remote.text) {
      return NextResponse.json(
        { error: remote.error || 'AI endpoint failed.' },
        { status: remote.status || 502 }
      );
    }

    return NextResponse.json({ text: remote.text });
  } catch {
    return NextResponse.json({ error: 'Invalid recipe request.' }, { status: 400 });
  }
}
