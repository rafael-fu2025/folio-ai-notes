import { NextResponse } from 'next/server';
import { AiConfig, AiRecipe, Note } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';
import { runRecipeLocally } from '@/lib/ai/engine';

export async function POST(req: Request) {
  try {
    const { recipe, note, aiConfig } = (await req.json()) as {
      recipe: AiRecipe;
      note: Note;
      aiConfig: AiConfig;
    };
    const remote = await requestOpenAICompatible(aiConfig, recipe.prompt, `# ${note.title}\n${note.content}`);
    if (remote.ok && remote.text) {
      return NextResponse.json({ text: remote.text, notice: null });
    }
    return NextResponse.json({
      text: runRecipeLocally(recipe, note),
      notice: remote.notice ?? null,
    });
  } catch {
    return NextResponse.json({ error: 'Invalid recipe request.' }, { status: 400 });
  }
}
