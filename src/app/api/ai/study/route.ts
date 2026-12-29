import { NextResponse } from 'next/server';
import { applyRequestedModel } from '@/lib/modelOptions';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { ChatTurn, requestOpenAICompatible } from '@/lib/ai/provider';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, HttpError, readJson } from '@/lib/api';
import { aiStudySchema } from '@/lib/validation';
import { loadOwnedNoteForAi } from '@/lib/ownership';
import { buildNoteContext } from '@/lib/ai/noteContext';
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { z } from 'zod';
import { requireServiceUser } from '@/lib/serviceGuards';
import { runWithAiTelemetryContext } from '@/lib/ai/telemetry';

const flashcardSchema = z.object({
  front: z.string().trim().min(1).max(5000),
  back: z.string().trim().min(1).max(5000),
});

const quizQuestionSchema = z.object({
  question: z.string().trim().min(1).max(4000),
  options: z.array(z.string().trim().min(1).max(2000)).min(2).max(6),
  answerIndex: z.number().int().min(0),
  explanation: z.string().max(4000).optional(),
});

function parseJsonArray(text: string): unknown[] | null {
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const attempts = [cleaned];
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start >= 0 && end > start) {
    attempts.push(cleaned.slice(start, end + 1));
  }
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object') {
        const firstArray = Object.values(parsed as Record<string, unknown>).find(Array.isArray);
        if (Array.isArray(firstArray)) return firstArray;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('study');
    return await runWithAiTelemetryContext({ userId: user.id, feature: 'study' }, async () => {
    await enforceUserAndIpRateLimitAsync(req, user.id, 'ai-study', { max: 60, windowMs: 60_000 });

    const body = await readJson(req, aiStudySchema, 250_000);
    const { action, question, history, count } = body;

    const noteCtx = await loadOwnedNoteForAi(user.id, body.noteId);
    const aiConfig = applyRequestedModel(await getAiConfigFromDb(), body.model);
    const context = buildNoteContext(noteCtx);

    if (action === 'flashcards') {
      const res = await requestOpenAICompatible(
        aiConfig,
        'Generate 4 to 6 crisp study flashcards from this material as a JSON array: [{"front": "Question or concept", "back": "Concise answer"}]. Return ONLY valid JSON.',
        context,
        'You are a study assistant. Output ONLY a valid JSON array of {front, back} objects without markdown fences.',
        undefined,
        undefined,
        { signal: req.signal }
      );
      if (!res.ok || !res.text) {
        return NextResponse.json(
          { error: res.error || 'Could not generate flashcards.' },
          { status: res.status || 502 }
        );
      }
      const parsed = parseJsonArray(res.text);
      if (!parsed) {
        throw new HttpError(502, 'AI returned an unexpected flashcard format. Try again.');
      }
      const cards: Array<{ front: string; back: string }> = [];
      for (const item of parsed) {
        const valid = flashcardSchema.safeParse(item);
        if (valid.success) cards.push(valid.data);
        if (cards.length >= 8) break;
      }
      if (cards.length === 0) {
        throw new HttpError(502, 'AI returned an unexpected flashcard format. Try again.');
      }
      return NextResponse.json({ cards });
    }

    if (action === 'quiz') {
      const quizCount = Math.min(10, Math.max(3, Math.round(count ?? 4)));
      const res = await requestOpenAICompatible(
        aiConfig,
        `Generate a ${quizCount}-question multiple-choice quiz from this material as a JSON array: [{"question": "...", "options": ["A", "B", "C", "D"], "answerIndex": 0, "explanation": "..."}]. Return ONLY valid JSON.`,
        context,
        'You are a study quiz generator. Output ONLY a valid JSON array without markdown fences.',
        undefined,
        undefined,
        { signal: req.signal }
      );
      if (!res.ok || !res.text) {
        return NextResponse.json(
          { error: res.error || 'Could not generate quiz.' },
          { status: res.status || 502 }
        );
      }
      const parsed = parseJsonArray(res.text);
      if (!parsed) {
        throw new HttpError(502, 'AI returned an unexpected quiz format. Try again.');
      }
      const questions: Array<{
        question: string;
        options: string[];
        answerIndex: number;
        explanation?: string;
      }> = [];
      for (const item of parsed) {
        const valid = quizQuestionSchema.safeParse(item);
        if (!valid.success) continue;
        const answerIndex = Math.min(
          Math.max(0, valid.data.answerIndex),
          valid.data.options.length - 1
        );
        questions.push({ ...valid.data, answerIndex });
        if (questions.length >= quizCount) break;
      }
      if (questions.length === 0) {
        throw new HttpError(502, 'AI returned an unexpected quiz format. Try again.');
      }
      return NextResponse.json({ questions });
    }

    if (action === 'tutor') {
      const q = (
        question || 'Quiz me on the most important concept in this note and guide me step by step.'
      ).trim();
      const tutorHistory: ChatTurn[] = Array.isArray(history)
        ? history
            .slice(-20)
            .map((turn) => ({
              role: turn.role === 'user' ? ('user' as const) : ('assistant' as const),
              content: turn.text.slice(0, 4000),
            }))
            .filter((turn) => turn.content.trim().length > 0)
        : [];
      const res = await requestOpenAICompatible(
        aiConfig,
        q,
        context,
        'You are a Socratic study tutor. Keep answers encouraging, concise, and grounded in the provided note. Ask one thoughtful check-for-understanding follow-up question at the end.',
        tutorHistory,
        undefined,
        { signal: req.signal }
      );
      if (!res.ok || !res.text) {
        return NextResponse.json(
          { error: res.error || 'Tutor could not respond.' },
          { status: res.status || 502 }
        );
      }
      return NextResponse.json({ reply: res.text });
    }

    if (action === 'audio_overview') {
      const res = await requestOpenAICompatible(
        aiConfig,
        'Write a clear, natural 90-second spoken audio overview of this note suitable for listening hands-free. Use plain spoken sentences with no markdown symbols, bullets, or URLs.',
        context,
        'You are an audio study narrator. Write smooth, spoken-word prose with zero markdown formatting.',
        undefined,
        undefined,
        { signal: req.signal }
      );
      if (!res.ok || !res.text) {
        return NextResponse.json(
          { error: res.error || 'Could not generate audio overview.' },
          { status: res.status || 502 }
        );
      }
      // Persist the new script immediately; any previously generated audio is
      // cleared until the TTS step saves the matching voice track.
      try {
        await ensureDatabaseReady();
        await getPool().query(
          `INSERT INTO note_audio_overviews
             (note_id, user_id, script, audio, mime_type, voice, tts_source, generated_at)
           VALUES ($1, $2, $3, NULL, 'audio/wav', '', 'browser', now())
           ON CONFLICT (note_id) DO UPDATE SET
             user_id = EXCLUDED.user_id,
             script = EXCLUDED.script,
             audio = NULL,
             mime_type = 'audio/wav',
             voice = '',
             tts_source = 'browser',
             generated_at = now()`,
          [body.noteId, user.id, res.text]
        );
      } catch (err) {
        console.error(
          '[ai/study] failed to persist audio overview script:',
          err instanceof Error ? err.message : err
        );
      }
      return NextResponse.json({ script: res.text });
    }

    return NextResponse.json({ error: 'Unsupported study action.' }, { status: 400 });
    });
  } catch (err) {
    return apiError(err);
  }
}
