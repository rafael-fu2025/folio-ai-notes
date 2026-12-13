import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { NextResponse } from 'next/server';
import { AiConfig, EnhanceBlock, Note } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';

type TransformMode = 'summarize' | 'tasks' | 'tighten';

const PROMPTS: Record<TransformMode, { system: string; user: string; heading: string }> = {
  summarize: {
    system:
      'You are Folio, an editorial note assistant. Write a concise Markdown summary of the note (and transcript if provided) with key takeaways and decisions. Return ONLY the Markdown summary.',
    user: 'Summarize this note into a crisp executive summary.',
    heading: '## Summary',
  },
  tasks: {
    system:
      'You are Folio, an action-item extractor. Extract every concrete next step from the note and transcript as Markdown checkboxes using `- [ ] Action item @Owner due:YYYY-MM-DD` (omit @Owner or due if unknown). Return ONLY the Markdown task list.',
    user: 'Extract all concrete action items from this note.',
    heading: '## Action Items',
  },
  tighten: {
    system:
      'You are Folio, an editorial copy editor. Tighten the provided text to be clearer, sharper, and more concise while preserving every fact, number, wiki-link [[...]], and task checkbox. Return ONLY the tightened Markdown.',
    user: 'Tighten this text for clarity and conciseness.',
    heading: '## Tightened Draft',
  },
};

export async function POST(req: Request) {
  try {
    const { mode, note, selectedText } = (await req.json()) as {
      mode: TransformMode;
      note: Note;
      selectedText?: string;
      aiConfig?: AiConfig;
    };
    const aiConfig = await getAiConfigFromDb();

    const spec = PROMPTS[mode];
    if (!spec) {
      return NextResponse.json({ error: 'Unsupported transform mode.' }, { status: 400 });
    }

    const transcriptBlock =
      !selectedText && note.transcript && note.transcript.length > 0
        ? `\n\nTranscript:\n${note.transcript.map((t) => `[${t.time}] ${t.speaker}: ${t.text}`).join('\n')}`
        : '';

    const sourceContext = selectedText?.trim()
      ? selectedText.trim()
      : `# ${note.title || 'Untitled'}\n${note.content}${transcriptBlock}`;

    if (!sourceContext.replace(/^#\s*Untitled\s*$/i, '').trim()) {
      return NextResponse.json(
        { error: 'Add some content to the note before running AI transforms.' },
        { status: 400 }
      );
    }

    const res = await requestOpenAICompatible(aiConfig, spec.user, sourceContext, spec.system);
    if (!res.ok || !res.text) {
      return NextResponse.json(
        { error: res.error || 'AI transform failed.' },
        { status: res.status || 502 }
      );
    }

    const text =
      mode === 'tighten' || res.text.startsWith('## ')
        ? res.text
        : `${spec.heading}\n${res.text}`;

    const blocks: EnhanceBlock[] = [
      {
        id: `ai-${mode}-${Date.now()}`,
        kind: 'ai',
        text,
      },
    ];

    return NextResponse.json({ text, blocks, replaceSelection: mode === 'tighten' && Boolean(selectedText?.trim()) });
  } catch {
    return NextResponse.json({ error: 'Invalid transform request.' }, { status: 400 });
  }
}
