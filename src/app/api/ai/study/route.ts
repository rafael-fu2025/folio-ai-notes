import { NextResponse } from 'next/server';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { requestOpenAICompatible } from '@/lib/ai/provider';
import { Note } from '@/lib/types';

type StudyAction = 'flashcards' | 'quiz' | 'tutor' | 'audio_overview';

export async function POST(req: Request) {
  try {
    const { action, note, question } = (await req.json()) as {
      action: StudyAction;
      note: Note;
      question?: string;
    };

    if (note?.isPrivate) {
      return NextResponse.json(
        { error: 'This note is privacy-locked and hidden from AI. Unlock it to use Study Mode.' },
        { status: 403 }
      );
    }

    const aiConfig = await getAiConfigFromDb();
    const transcriptBlock =
      note.transcript && note.transcript.length > 0
        ? `\n\nTranscript:\n${note.transcript.map((t) => `[${t.time}] ${t.speaker}: ${t.text}`).join('\n')}`
        : '';
    const context = `# ${note.title || 'Untitled'}\n${note.content || ''}${transcriptBlock}`;

    if (action === 'flashcards') {
      const res = await requestOpenAICompatible(
        aiConfig,
        'Generate 4 to 6 crisp study flashcards from this material as a JSON array: [{"front": "Question or concept", "back": "Concise answer"}]. Return ONLY valid JSON.',
        context,
        'You are a study assistant. Output ONLY a valid JSON array of {front, back} objects without markdown fences.'
      );
      if (!res.ok || !res.text) {
        return NextResponse.json({ error: res.error || 'Could not generate flashcards.' }, { status: 502 });
      }
      const cleaned = res.text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      try {
        const parsed = JSON.parse(cleaned) as Array<{ front: string; back: string }>;
        return NextResponse.json({
          cards: Array.isArray(parsed)
            ? parsed.filter((c) => c.front && c.back).slice(0, 8)
            : [],
        });
      } catch {
        return NextResponse.json({ error: 'AI returned an unexpected flashcard format. Try again.' }, { status: 502 });
      }
    }

    if (action === 'quiz') {
      const res = await requestOpenAICompatible(
        aiConfig,
        'Generate a 4-question multiple-choice quiz from this material as a JSON array: [{"question": "...", "options": ["A", "B", "C", "D"], "answerIndex": 0, "explanation": "..."}]. Return ONLY valid JSON.',
        context,
        'You are a study quiz generator. Output ONLY a valid JSON array without markdown fences.'
      );
      if (!res.ok || !res.text) {
        return NextResponse.json({ error: res.error || 'Could not generate quiz.' }, { status: 502 });
      }
      const cleaned = res.text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      try {
        const parsed = JSON.parse(cleaned);
        return NextResponse.json({ questions: Array.isArray(parsed) ? parsed.slice(0, 6) : [] });
      } catch {
        return NextResponse.json({ error: 'AI returned an unexpected quiz format. Try again.' }, { status: 502 });
      }
    }

    if (action === 'tutor') {
      const q = (question || 'Quiz me on the most important concept in this note and guide me step by step.').trim();
      const res = await requestOpenAICompatible(
        aiConfig,
        q,
        context,
        'You are a Socratic study tutor. Keep answers encouraging, concise, and grounded in the provided note. Ask one thoughtful check-for-understanding follow-up question at the end.'
      );
      if (!res.ok || !res.text) {
        return NextResponse.json({ error: res.error || 'Tutor could not respond.' }, { status: 502 });
      }
      return NextResponse.json({ reply: res.text });
    }

    if (action === 'audio_overview') {
      const res = await requestOpenAICompatible(
        aiConfig,
        'Write a clear, natural 90-second spoken audio overview of this note suitable for listening hands-free. Use plain spoken sentences with no markdown symbols, bullets, or URLs.',
        context,
        'You are an audio study narrator. Write smooth, spoken-word prose with zero markdown formatting.'
      );
      if (!res.ok || !res.text) {
        return NextResponse.json({ error: res.error || 'Could not generate audio overview.' }, { status: 502 });
      }
      return NextResponse.json({ script: res.text });
    }

    return NextResponse.json({ error: 'Unsupported study action.' }, { status: 400 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Study Mode request failed';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
