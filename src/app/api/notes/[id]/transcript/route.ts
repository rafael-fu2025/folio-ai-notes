import { NextResponse } from 'next/server';
import { appendTranscriptSegments, getAiConfigFromDb } from '@/lib/workspaceRepo';
import { deriveAudioTranscriptionUrl, getCandidateApiKeys, isKeyFailoverError } from '@/lib/ai/provider';

function parseTextTranscript(raw: string): Array<{ speaker: string; time: string; text: string }> {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && l !== 'WEBVTT' && !/^\d+$/.test(l));

  const segments: Array<{ speaker: string; time: string; text: string }> = [];
  let pendingTime = '00:00';

  for (const line of lines) {
    const vttTime = line.match(/^(\d{2}:\d{2}(?::\d{2})?)(?:[.,]\d+)?\s*-->/);
    if (vttTime) {
      pendingTime = vttTime[1];
      continue;
    }

    const bracketMatch = line.match(/^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+([^:]{1,40}):\s+(.+)$/);
    if (bracketMatch) {
      segments.push({
        time: bracketMatch[1],
        speaker: bracketMatch[2].trim(),
        text: bracketMatch[3].trim(),
      });
      continue;
    }

    const speakerMatch = line.match(/^([A-Za-z0-9 _.-]{1,40}):\s+(.+)$/);
    if (speakerMatch) {
      segments.push({
        time: pendingTime,
        speaker: speakerMatch[1].trim(),
        text: speakerMatch[2].trim(),
      });
      continue;
    }

    segments.push({
      time: pendingTime,
      speaker: 'Speaker',
      text: line,
    });
  }

  return segments;
}

export async function POST(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const noteId = context.params.id;
    const contentType = req.headers.get('content-type') || '';

    // 1. JSON payload: single segment or array of segments
    if (contentType.includes('application/json')) {
      const body = (await req.json()) as {
        segments?: Array<{ speaker?: string; time?: string; startMs?: number; text: string }>;
        speaker?: string;
        time?: string;
        startMs?: number;
        text?: string;
      };
      const rawSegments = Array.isArray(body.segments)
        ? body.segments
        : body.text?.trim()
        ? [{ speaker: body.speaker, time: body.time, startMs: body.startMs, text: body.text }]
        : [];
      const clean = rawSegments
        .filter((s) => s.text?.trim())
        .map((s) => ({
          speaker: (s.speaker || 'You').trim(),
          time: s.time,
          startMs: typeof s.startMs === 'number' ? s.startMs : undefined,
          text: s.text.trim(),
        }));
      if (!clean.length) {
        return NextResponse.json({ error: 'Provide at least one transcript segment.' }, { status: 400 });
      }
      const inserted = await appendTranscriptSegments(noteId, clean);
      return NextResponse.json({ segments: inserted }, { status: 201 });
    }

    // 2. Multipart form upload: .vtt/.srt/.txt transcript OR audio transcription via OpenAI-compatible Whisper endpoint
    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData();
      const file = form.get('file') || form.get('audio');
      const speakerOverride = String(form.get('speaker') || '').trim();
      if (!(file instanceof File)) {
        return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });
      }

      const nameLower = file.name.toLowerCase();
      if (
        nameLower.endsWith('.txt') ||
        nameLower.endsWith('.vtt') ||
        nameLower.endsWith('.srt') ||
        file.type.startsWith('text/')
      ) {
        const text = await file.text();
        const parsed = parseTextTranscript(text);
        if (!parsed.length) {
          return NextResponse.json({ error: 'Uploaded transcript file was empty.' }, { status: 400 });
        }
        const inserted = await appendTranscriptSegments(noteId, parsed);
        return NextResponse.json({ segments: inserted }, { status: 201 });
      }

      // Audio file: forward to configured OpenAI-compatible /audio/transcriptions endpoint
      const aiConfig = await getAiConfigFromDb();
      const transcriptionUrl = deriveAudioTranscriptionUrl(aiConfig.endpointUrl);
      if (!transcriptionUrl) {
        return NextResponse.json(
          {
            error:
              'Configure an OpenAI-compatible AI endpoint in Settings (with /v1/audio/transcriptions support, e.g. OpenAI Whisper or local faster-whisper) to transcribe audio files, or upload a .vtt/.srt/.txt transcript.',
          },
          { status: 400 }
        );
      }

      const apiKeys = getCandidateApiKeys(aiConfig);
      let res: Response | null = null;
      let lastDetail = '';
      for (let k = 0; k < apiKeys.length; k++) {
        const forwardForm = new FormData();
        forwardForm.append('file', file, file.name);
        forwardForm.append('model', process.env.FOLIO_WHISPER_MODEL || 'whisper-1');
        const headers: Record<string, string> = {};
        if (apiKeys[k]) {
          headers.Authorization = `Bearer ${apiKeys[k]}`;
        }
        res = await fetch(transcriptionUrl, {
          method: 'POST',
          headers,
          body: forwardForm,
        });
        if (res.ok) break;
        lastDetail = await res.text().catch(() => '');
        if (!isKeyFailoverError(res.status, lastDetail) || k === apiKeys.length - 1) {
          break;
        }
      }

      if (!res || !res.ok) {
        return NextResponse.json(
          {
            error: `Audio transcription endpoint (${transcriptionUrl}) returned HTTP ${res?.status ?? 502}${lastDetail ? `: ${lastDetail.slice(0, 180)}` : ''}.`,
          },
          { status: 502 }
        );
      }

      const data = (await res.json()) as {
        text?: string;
        segments?: Array<{ start?: number; text?: string }>;
      };

      const defaultSpeaker = speakerOverride || 'Speaker';
      const segmentsToInsert =
        Array.isArray(data.segments) && data.segments.length > 0
          ? data.segments
              .filter((s) => s.text?.trim())
              .map((s) => ({
                speaker: defaultSpeaker,
                startMs: Math.round((s.start || 0) * 1000),
                text: s.text!.trim(),
              }))
          : data.text?.trim()
          ? [{ speaker: defaultSpeaker, startMs: 0, text: data.text.trim() }]
          : [];

      if (!segmentsToInsert.length) {
        return NextResponse.json({ error: 'Transcription endpoint returned empty text.' }, { status: 502 });
      }

      const inserted = await appendTranscriptSegments(noteId, segmentsToInsert);
      return NextResponse.json({ segments: inserted }, { status: 201 });
    }

    return NextResponse.json({ error: 'Unsupported content type.' }, { status: 415 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to process transcript';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
