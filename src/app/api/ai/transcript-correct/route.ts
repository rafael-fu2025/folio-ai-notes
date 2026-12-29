import { NextResponse } from 'next/server';
import { getAiConfigFromDb } from '@/lib/workspaceRepo';
import { applyRequestedModel } from '@/lib/modelOptions';
import { requestOpenAICompatible } from '@/lib/ai/provider';
import { runWithAiTelemetryContext } from '@/lib/ai/telemetry';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, AuthError, readJson, ValidationError } from '@/lib/api';
import { aiTranscriptCorrectSchema } from '@/lib/validation';
import { getOwnedNote } from '@/lib/ownership';
import { getPool } from '@/lib/db';
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { TranscriptCorrection } from '@/lib/types';
import {
  buildTranscriptCorrectionPrompt,
  parseTranscriptCorrections,
  TRANSCRIPT_CORRECTION_MAX_TOKENS,
} from '@/lib/ai/transcriptCorrections';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

const MAX_SEGMENTS_FOR_AI = 300;

interface TranscriptRow {
  id: string;
  speaker: string;
  start_ms: number;
  text: string;
}

/**
 * Suggest context-aware corrections for a note's transcript.
 *
 * This endpoint is read-only: it never modifies transcript segments. The
 * client shows the proposed corrections for review, and only approved
 * corrections are applied through `PATCH /api/notes/[id]/transcript`.
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('ai');
    await enforceUserAndIpRateLimitAsync(req, user.id, 'ai-transcript-correct', { max: 30, windowMs: 60_000 });

    const body = await readJson(req, aiTranscriptCorrectSchema, 16 * 1024);
    const pool = getPool();
    // Ownership + privacy lock enforced (403 for privacy-locked notes, 404 for foreign notes).
    const note = await getOwnedNote(pool, user.id, body.noteId);
    if (note.is_private) {
      throw new AuthError(403, 'This note is privacy-locked and cannot be used with AI.');
    }

    const segRes = await pool.query<TranscriptRow>(
      `SELECT id, speaker, start_ms, text
       FROM transcript_segments
       WHERE note_id = $1 AND user_id = $2
       ORDER BY start_ms ASC, created_at ASC
       LIMIT $3`,
      [note.id, user.id, MAX_SEGMENTS_FOR_AI]
    );
    if (segRes.rows.length === 0) {
      throw new ValidationError('This note has no transcript segments to correct.');
    }

    const aiConfig = applyRequestedModel(await getAiConfigFromDb(), body.model);
    const prompt = buildTranscriptCorrectionPrompt({
      title: note.title || '',
      content: note.content_md || '',
      segments: segRes.rows.map((r) => ({
        speaker: r.speaker,
        startMs: Number(r.start_ms) || 0,
        text: r.text,
      })),
    });

    const res = await runWithAiTelemetryContext(
      { userId: user.id, feature: 'transcript-correct' },
      () =>
        requestOpenAICompatible(
          { ...aiConfig, temperature: 0.1 },
          prompt.user,
          prompt.context,
          prompt.system,
          undefined,
          undefined,
          { signal: req.signal, maxTokens: TRANSCRIPT_CORRECTION_MAX_TOKENS }
        )
    );

    if (!res.ok || !res.text) {
      return NextResponse.json(
        { error: res.error || 'Failed to generate transcript corrections.' },
        { status: res.status || 502 }
      );
    }

    const parsed = parseTranscriptCorrections(
      res.text,
      segRes.rows.map((r) => ({ text: r.text }))
    );

    const corrections: TranscriptCorrection[] = [];
    for (const item of parsed) {
      const row = segRes.rows[item.index];
      if (!row) continue;
      corrections.push({
        segmentId: row.id,
        index: item.index,
        original: row.text,
        corrected: item.corrected,
        ...(item.reason ? { reason: item.reason } : {}),
      });
    }

    return NextResponse.json({
      corrections,
      segmentCount: segRes.rows.length,
      truncatedSegments: segRes.rows.length >= MAX_SEGMENTS_FOR_AI,
    });
  } catch (err) {
    return apiError(err);
  }
}
