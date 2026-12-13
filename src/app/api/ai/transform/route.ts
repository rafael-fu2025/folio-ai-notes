import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { NextResponse } from 'next/server';
import { AiConfig, EnhanceBlock, Note } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';

type TransformMode =
  | 'summarize'
  | 'tasks'
  | 'tighten'
  | 'fix'
  | 'tone-friendly'
  | 'tone-professional'
  | 'tone-concise'
  | 'translate'
  | 'custom';

const PROMPTS: Record<Exclude<TransformMode, 'translate' | 'custom'>, { system: string; user: string; heading: string; inlineReplace: boolean }> = {
  summarize: {
    system:
      'You are Folio, an editorial note assistant. Write a concise Markdown summary of the provided text (and transcript if provided) with key takeaways and decisions. Return ONLY the Markdown summary.',
    user: 'Summarize this text into crisp key takeaways.',
    heading: '## Summary',
    inlineReplace: false,
  },
  tasks: {
    system:
      'You are Folio, an action-item extractor. Extract every concrete next step from the note and transcript as Markdown checkboxes using `- [ ] Action item @Owner due:YYYY-MM-DD` (omit @Owner or due if unknown). Return ONLY the Markdown task list.',
    user: 'Extract all concrete action items from this note.',
    heading: '## Action Items',
    inlineReplace: false,
  },
  tighten: {
    system:
      'You are Folio, an editorial copy editor. Shorten and tighten the provided text to be clearer and sharper while preserving every fact, number, wiki-link [[...]], and task checkbox. Return ONLY the shortened Markdown.',
    user: 'Shorten this text for clarity and conciseness.',
    heading: '## Tightened Draft',
    inlineReplace: true,
  },
  fix: {
    system:
      'You are Folio, a careful proofreader. Fix all spelling, grammar, and punctuation errors in the provided text without changing its meaning, structure, wiki-links [[...]], or task checkboxes. Return ONLY the corrected text.',
    user: 'Fix spelling and grammar in this text.',
    heading: '## Proofread Draft',
    inlineReplace: true,
  },
  'tone-friendly': {
    system:
      'You are Folio. Rewrite the provided text in a warm, friendly, approachable tone while keeping all facts and Markdown formatting intact. Return ONLY the rewritten text.',
    user: 'Rewrite this text in a friendly tone.',
    heading: '## Friendly Rewrite',
    inlineReplace: true,
  },
  'tone-professional': {
    system:
      'You are Folio. Rewrite the provided text in a polished, professional business tone while keeping all facts and Markdown formatting intact. Return ONLY the rewritten text.',
    user: 'Rewrite this text in a professional tone.',
    heading: '## Professional Rewrite',
    inlineReplace: true,
  },
  'tone-concise': {
    system:
      'You are Folio. Rewrite the provided text in a crisp, concise editorial tone with zero fluff while preserving every key fact and Markdown formatting. Return ONLY the rewritten text.',
    user: 'Rewrite this text in a concise tone.',
    heading: '## Concise Rewrite',
    inlineReplace: true,
  },
};

export async function POST(req: Request) {
  try {
    const { mode, note, selectedText, targetLanguage, customPrompt } = (await req.json()) as {
      mode: TransformMode;
      note: Note;
      selectedText?: string;
      targetLanguage?: string;
      customPrompt?: string;
      aiConfig?: AiConfig;
    };

    if (note?.isPrivate) {
      return NextResponse.json(
        { error: 'This note is privacy-locked and hidden from AI. Unlock it in the note header first.' },
        { status: 403 }
      );
    }

    const aiConfig = await getAiConfigFromDb();

    let systemPrompt = '';
    let userPrompt = '';
    let heading = '## AI Result';
    let inlineReplace = false;

    if (mode === 'translate') {
      const lang = (targetLanguage || 'English').trim();
      systemPrompt = `You are Folio, a fluent translator. Translate the provided text accurately into ${lang} while preserving Markdown formatting, wiki-links [[...]], and task checkboxes. Return ONLY the translated text.`;
      userPrompt = `Translate this text into ${lang}.`;
      heading = `## Translation (${lang})`;
      inlineReplace = Boolean(selectedText?.trim());
    } else if (mode === 'custom') {
      const instruction = (customPrompt || '').trim();
      if (!instruction) {
        return NextResponse.json({ error: 'Provide a custom editing instruction.' }, { status: 400 });
      }
      systemPrompt =
        'You are Folio, an editorial assistant. Follow the user’s exact editing instruction on the provided text while preserving Markdown formatting. Return ONLY the resulting text.';
      userPrompt = instruction;
      heading = '## Custom Edit';
      inlineReplace = Boolean(selectedText?.trim());
    } else {
      const spec = PROMPTS[mode];
      if (!spec) {
        return NextResponse.json({ error: 'Unsupported transform mode.' }, { status: 400 });
      }
      systemPrompt = spec.system;
      userPrompt = spec.user;
      heading = spec.heading;
      inlineReplace = spec.inlineReplace;
    }

    const transcriptBlock =
      !selectedText && note.transcript && note.transcript.length > 0
        ? `\n\nTranscript:\n${note.transcript.map((t) => `[${t.time}] ${t.speaker}: ${t.text}`).join('\n')}`
        : '';

    const sourceContext = selectedText?.trim()
      ? selectedText.trim()
      : `${note.title ? `# ${note.title}\n\n` : ''}${note.content || ''}${transcriptBlock}`.trim();

    if (!sourceContext.replace(/^#\s*Untitled\s*$/i, '').trim()) {
      return NextResponse.json(
        { error: 'Add some content to the note before running AI writing tools.' },
        { status: 400 }
      );
    }

    const strictSystem = `${systemPrompt} Strictly operate ONLY on the exact text inside ---BEGIN TEXT--- and ---END TEXT---. Never invent new topics, examples, or unrelated sentences. Preserve Markdown image embeds like ![name](/api/attachments/...) verbatim without altering URLs.`;
    const fullUserPrompt = `${userPrompt}\n\n---BEGIN TEXT---\n${sourceContext}\n---END TEXT---`;
    const transformConfig: AiConfig = {
      ...aiConfig,
      temperature: Math.min(aiConfig.temperature ?? 0.3, 0.2),
    };

    const res = await requestOpenAICompatible(transformConfig, fullUserPrompt, '', strictSystem);
    if (!res.ok || !res.text) {
      return NextResponse.json(
        { error: res.error || 'AI writing tool failed.' },
        { status: res.status || 502 }
      );
    }

    const text =
      inlineReplace || res.text.startsWith('## ')
        ? res.text
        : `${heading}\n${res.text}`;

    const blocks: EnhanceBlock[] = [
      {
        id: `ai-${mode}-${Date.now()}`,
        kind: 'ai',
        text,
      },
    ];

    return NextResponse.json({
      text,
      blocks,
      replaceSelection: inlineReplace && Boolean(selectedText?.trim()),
    });
  } catch {
    return NextResponse.json({ error: 'Invalid transform request.' }, { status: 400 });
  }
}
