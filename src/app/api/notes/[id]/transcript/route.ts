import { NextResponse } from 'next/server';
import {
  HttpError,
  PayloadTooLargeError,
  ValidationError,
  apiError,
  assertSameOrigin,
  parseUuidParam,
  readFormDataWithLimit,
  readJson,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, formatMsToTimestamp, getPool, withTransaction } from '@/lib/db';
import { assertNoteOwned } from '@/lib/ownership';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { enforceRateLimitAsync, enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { assertServiceAllowed } from '@/lib/serviceGuards';
import { safeFetchBuffer, validateAiEndpoint } from '@/lib/safeFetch';
import { transcriptBodySchema, transcriptCorrectionsApplySchema } from '@/lib/validation';
import { appendTranscriptSegments, getAiConfigFromDb } from '@/lib/workspaceRepo';
import {
  deriveAudioTranscriptionUrl,
  deriveChatCompletionsUrls,
  getCandidateApiKeys,
  isKeyFailoverError,
} from '@/lib/ai/provider';
import type { AiConfig } from '@/lib/types';

export const dynamic = 'force-dynamic';

const MAX_MULTIPART_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_TRANSCRIPT_BYTES = 10 * 1024 * 1024;
const MAX_AI_RESPONSE_BYTES = 5 * 1024 * 1024;

const TIME_TOKEN = String.raw`(?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?`;
const CUE_TIME_RE = new RegExp(`^(${TIME_TOKEN})\\s*-->\\s*(${TIME_TOKEN})(?:\\s+.*)?$`);
const LEADING_TS_RE = new RegExp(`^\\[?(${TIME_TOKEN})\\]?(?:\\s+|$)`);
const SPEAKER_RE = /^\*{0,2}([A-Za-z0-9][A-Za-z0-9 _.'\-()]{0,39}?)\*{0,2}\s*:\s*\*{0,2}\s+(.+)$/;

interface ParsedSegment {
  speaker: string;
  time: string;
  startMs: number;
  text: string;
}

interface ParsedLine {
  speaker: string;
  text: string;
  timeMs?: number;
}

function parseTimestampToken(token: string): number | null {
  const clean = token.trim().replace(',', '.');
  const [main, frac] = clean.split('.');
  if (!main) return null;
  const parts = main.split(':').map((p) => Number(p));
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  let seconds = 0;
  if (parts.length === 3) seconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
  else if (parts.length === 2) seconds = parts[0] * 60 + parts[1];
  else if (parts.length === 1) seconds = parts[0];
  else return null;
  const msPart = frac ? Number(frac.padEnd(3, '0').slice(0, 3)) : 0;
  return Math.round(seconds * 1000 + (Number.isFinite(msPart) ? msPart : 0));
}

function isStageNote(line: string): boolean {
  return /^\*{0,2}\[[^\]]+\]\*{0,2}$/.test(line.trim());
}

/**
 * Parse a single transcript line (plain text, or a merged VTT/SRT cue text)
 * into a speaker + text, recognizing leading timestamps, VTT voice tags,
 * bracketed stage directions and "Name: text" speaker prefixes.
 */
function parseSpeakerLine(line: string, defaultSpeaker: string): ParsedLine | null {
  let s = line.trim();
  if (!s) return null;
  if (isStageNote(s)) return null;

  let timeMs: number | undefined;
  const tsMatch = s.match(LEADING_TS_RE);
  if (tsMatch) {
    const parsedTime = parseTimestampToken(tsMatch[1]);
    if (parsedTime !== null) {
      timeMs = parsedTime;
      s = s.slice(tsMatch[0].length).trim();
      if (!s) return null;
    }
  }
  if (isStageNote(s)) return null;

  let voiceSpeaker: string | null = null;
  const voiceMatch = s.match(/^<v(?:\.[^\s>]+)*\s+([^>]+)>/i);
  if (voiceMatch) {
    voiceSpeaker = voiceMatch[1].trim();
  }
  if (/<[^>]+>/.test(s)) {
    s = s.replace(/<[^>]+>/g, '').trim();
  }
  if (!s || isStageNote(s)) return null;

  const speakerMatch = s.match(SPEAKER_RE);
  if (speakerMatch) {
    const speaker = speakerMatch[1].trim();
    const text = speakerMatch[2].trim();
    if (text) return { speaker, text, timeMs };
  }

  return { speaker: voiceSpeaker || defaultSpeaker, text: s, timeMs };
}

function isCueIdLine(lines: string[], startIndex: number): boolean {
  for (let j = startIndex; j < lines.length; j++) {
    const next = lines[j].trim();
    if (!next) continue;
    return CUE_TIME_RE.test(next);
  }
  return false;
}

/**
 * Robust VTT/SRT/plain-text transcript parser.
 * Handles CRLF/CR, folded lines, WEBVTT headers, NOTE/STYLE/REGION blocks,
 * SRT/VTT cue ids, cue settings, multiline cues, bracketed timestamps,
 * speaker prefixes and stage directions.
 */
function parseTextTranscript(raw: string, defaultSpeaker = 'Speaker'): ParsedSegment[] {
  const normalized = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]+/g, ' ');
  const lines = normalized.split('\n');
  const segments: ParsedSegment[] = [];

  let currentCue: { startMs: number; lines: string[] } | null = null;
  let skipBlock = false;
  let lastTimeMs = 0;

  const flushCue = () => {
    if (!currentCue) return;
    const cue = currentCue;
    currentCue = null;
    const joined = cue.lines.join(' ').replace(/\s+/g, ' ').trim();
    if (!joined) return;
    const parsed = parseSpeakerLine(joined, defaultSpeaker);
    if (!parsed || !parsed.text) return;
    segments.push({
      speaker: parsed.speaker,
      time: formatMsToTimestamp(cue.startMs),
      startMs: cue.startMs,
      text: parsed.text,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      flushCue();
      skipBlock = false;
      continue;
    }
    if (skipBlock) continue;
    if (/^WEBVTT(?:\s|$)/i.test(line)) continue;
    if (/^(NOTE|STYLE|REGION)(?:\s|$)/i.test(line)) {
      flushCue();
      skipBlock = true;
      continue;
    }

    const cueMatch = line.match(CUE_TIME_RE);
    if (cueMatch) {
      flushCue();
      const startMs = parseTimestampToken(cueMatch[1]);
      if (startMs !== null) {
        currentCue = { startMs, lines: [] };
        lastTimeMs = startMs;
      }
      continue;
    }

    if (currentCue) {
      // A numeric SRT cue id may directly follow the previous cue when the
      // blank separator line is missing.
      if (/^\d+$/.test(line) && isCueIdLine(lines, i + 1)) {
        flushCue();
        continue;
      }
      currentCue.lines.push(line);
      continue;
    }

    // Cue identifier (SRT index or VTT cue id) immediately preceding a cue timing line.
    if (isCueIdLine(lines, i + 1)) {
      continue;
    }

    const parsed = parseSpeakerLine(line, defaultSpeaker);
    if (!parsed || !parsed.text) continue;
    const startMs = parsed.timeMs !== undefined ? parsed.timeMs : lastTimeMs;
    if (parsed.timeMs !== undefined) lastTimeMs = parsed.timeMs;
    segments.push({
      speaker: parsed.speaker,
      time: formatMsToTimestamp(startMs),
      startMs,
      text: parsed.text,
    });
  }

  flushCue();
  return segments;
}

function deriveAudioFormat(fileName: string, mime: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.mp3') || mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (lower.endsWith('.wav') || mime.includes('wav')) return 'wav';
  if (lower.endsWith('.ogg') || mime.includes('ogg')) return 'ogg';
  if (lower.endsWith('.webm') || mime.includes('webm')) return 'webm';
  if (lower.endsWith('.m4a') || mime.includes('mp4') || mime.includes('m4a')) return 'm4a';
  if (lower.endsWith('.flac') || mime.includes('flac')) return 'flac';
  return 'wav';
}

function parseOptionalFormString(
  form: FormData,
  name: string,
  maxLength: number
): string {
  const raw = form.get(name);
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (value.length > maxLength) {
    throw new ValidationError(`${name} must be at most ${maxLength} characters.`);
  }
  return value;
}

interface WhisperResult {
  segments: Array<{ speaker: string; startMs: number; text: string }>;
  ok: boolean;
  status: number;
  detail: string;
}

async function tryWhisper(
  file: Blob,
  fileName: string,
  transcriptionUrl: string,
  aiConfig: AiConfig,
  apiKeys: string[],
  defaultSpeaker: string,
  languageHint: string
): Promise<WhisperResult> {
  const allowLocal = aiConfig.provider === 'local';
  let lastStatus = 502;
  let lastDetail = '';

  for (let k = 0; k < apiKeys.length; k++) {
    const key = apiKeys[k];
    const forwardForm = new FormData();
    forwardForm.append('file', file, fileName || 'audio.webm');
    forwardForm.append('model', process.env.FOLIO_WHISPER_MODEL || 'whisper-1');
    if (languageHint) {
      forwardForm.append('language', languageHint);
    }
    const headers: Record<string, string> = {};
    if (key) headers.Authorization = `Bearer ${key}`;

    try {
      const result = await safeFetchBuffer(transcriptionUrl, {
        method: 'POST',
        body: forwardForm,
        headers,
        allowLocal,
        timeoutMs: 120_000,
        maxBytes: MAX_AI_RESPONSE_BYTES,
        allowedContentTypes: ['application/json'],
      });

      if (result.ok) {
        try {
          const data = JSON.parse(result.text) as {
            text?: string;
            segments?: Array<{ start?: number; text?: string }>;
          };
          if (Array.isArray(data.segments) && data.segments.length > 0) {
            const segments = data.segments
              .filter((s) => typeof s.text === 'string' && s.text.trim())
              .map((s) => ({
                speaker: defaultSpeaker,
                startMs: Math.max(0, Math.round((Number(s.start) || 0) * 1000)),
                text: (s.text as string).trim(),
              }));
            if (segments.length > 0) {
              return { segments, ok: true, status: result.status, detail: '' };
            }
          }
          if (typeof data.text === 'string' && data.text.trim()) {
            return {
              segments: [{ speaker: defaultSpeaker, startMs: 0, text: data.text.trim() }],
              ok: true,
              status: result.status,
              detail: '',
            };
          }
        } catch {
          // fall through to error reporting below
        }
        lastStatus = 502;
        lastDetail = 'Empty transcription response.';
        break;
      }

      lastStatus = result.status;
      lastDetail = result.text.slice(0, 200);
      if (isKeyFailoverError(result.status, result.text) && k < apiKeys.length - 1) {
        continue;
      }
      break;
    } catch (err) {
      lastStatus = 502;
      lastDetail = err instanceof Error ? err.message : 'Network error';
      break;
    }
  }

  return { segments: [], ok: false, status: lastStatus, detail: lastDetail };
}

async function tryMultimodal(
  file: Blob,
  fileName: string,
  mime: string,
  chatUrls: string[],
  aiConfig: AiConfig,
  apiKeys: string[],
  defaultSpeaker: string,
  languageHint: string
): Promise<{ segments: Array<{ speaker: string; startMs: number; text: string }>; detail: string }> {
  const allowLocal = aiConfig.provider === 'local';
  const audioBuf = Buffer.from(await file.arrayBuffer());
  if (audioBuf.length === 0) {
    throw new ValidationError('Uploaded file is empty.');
  }
  const audioBase64 = audioBuf.toString('base64');
  const format = deriveAudioFormat(fileName, mime);
  let lastDetail = '';

  outer: for (const chatUrl of chatUrls) {
    for (let k = 0; k < apiKeys.length; k++) {
      const key = apiKeys[k];
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (key) headers.Authorization = `Bearer ${key}`;

      const payload = {
        model: aiConfig.model,
        temperature: 0.1,
        messages: [
          {
            role: 'system',
            content:
              'You are Folio Transcriber. Accurately transcribe all spoken words in the provided audio. Output only the clean transcript text with punctuation. Do not add commentary or headings.',
          },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: languageHint
                  ? `Transcribe this audio accurately (primary language: ${languageHint}).`
                  : 'Transcribe this audio accurately.',
              },
              {
                type: 'input_audio',
                input_audio: { data: audioBase64, format },
              },
            ],
          },
        ],
      };

      try {
        const result = await safeFetchBuffer(chatUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          allowLocal,
          timeoutMs: 120_000,
          maxBytes: MAX_AI_RESPONSE_BYTES,
          allowedContentTypes: ['application/json'],
        });

        if (result.ok) {
          let rawText = '';
          try {
            const data = JSON.parse(result.text) as {
              choices?: Array<{ message?: { content?: string }; text?: string }>;
            };
            rawText = (
              data.choices?.[0]?.message?.content ||
              data.choices?.[0]?.text ||
              ''
            ).trim();
          } catch {
            rawText = '';
          }
          if (rawText) {
            const lines = rawText
              .split(/\n+/)
              .map((l) => l.trim())
              .filter(Boolean);
            return {
              segments: lines.map((line, idx) => ({
                speaker: defaultSpeaker,
                startMs: idx * 5000,
                text: line,
              })),
              detail: '',
            };
          }
          lastDetail = 'Empty multimodal response.';
          break; // try next chat URL
        }

        lastDetail = `HTTP ${result.status}: ${result.text.slice(0, 200)}`;
        if (isKeyFailoverError(result.status, result.text) && k < apiKeys.length - 1) {
          continue;
        }
        if (result.status === 404 || result.status === 405) {
          break; // try next chat URL
        }
        break outer;
      } catch (err) {
        lastDetail = err instanceof Error ? err.message : 'Network error';
        break outer;
      }
    }
  }

  return { segments: [], detail: lastDetail };
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam((await context.params).id, 'id');

    await ensureDatabaseReady();
    // Ownership must be checked before reading heavy bodies or calling upstream.
    const note = await assertNoteOwned(getPool(), user.id, noteId);
    if (note.is_private) {
      throw new HttpError(
        403,
        'This note is privacy-locked. Unlock it before modifying or uploading transcripts.'
      );
    }

    const contentType = (req.headers.get('content-type') || '').toLowerCase();
    const clientId = req.headers.get('x-folio-client-id');

    // 1. JSON payload: single segment or array of segments
    if (contentType.includes('application/json')) {
      await enforceRateLimitAsync(req, 'transcript:append', { max: 120, windowMs: 60_000 });
      const body = await readJson(req, transcriptBodySchema, 2 * 1024 * 1024);
      const rawSegments = body.segments
        ? body.segments
        : [
            {
              speaker: body.speaker,
              time: body.time,
              startMs: body.startMs,
              endMs: body.endMs,
              text: body.text as string,
            },
          ];

      const clean = rawSegments
        .filter((s) => typeof s.text === 'string' && s.text.trim())
        .map((s) => ({
          speaker: (s.speaker || 'You').trim() || 'You',
          time: s.time,
          startMs: typeof s.startMs === 'number' ? s.startMs : undefined,
          endMs: typeof s.endMs === 'number' ? s.endMs : undefined,
          text: s.text.trim(),
        }));

      if (!clean.length) {
        throw new ValidationError('Provide at least one transcript segment.');
      }

      const inserted = await appendTranscriptSegments(noteId, clean);
      publishWorkspaceEvent(user.id, { resource: 'transcript', id: noteId, clientId });
      return NextResponse.json({ segments: inserted }, { status: 201 });
    }

    // 2. Multipart form upload: transcript text file OR audio transcription
    if (contentType.includes('multipart/form-data')) {
      await enforceRateLimitAsync(req, 'transcript:upload', { max: 20, windowMs: 5 * 60_000 });
      await enforceRateLimitKeyAsync(`transcript:upload:user:${user.id}`, {
        max: 20,
        windowMs: 5 * 60_000,
      });
      const form = await readFormDataWithLimit(req, MAX_MULTIPART_BYTES);

      const fileValue = form.get('file') ?? form.get('audio');
      if (!(fileValue instanceof Blob)) {
        throw new ValidationError('No file uploaded.');
      }
      const file = fileValue;
      if (file.size <= 0) {
        throw new ValidationError('Uploaded file is empty.');
      }
      if (file.size > MAX_MULTIPART_BYTES) {
        throw new PayloadTooLargeError('Uploaded file is too large.');
      }

      const speakerOverride = parseOptionalFormString(form, 'speaker', 120);
      const languageHint = parseOptionalFormString(form, 'language', 40);
      const defaultSpeaker = speakerOverride || 'Speaker';
      const fileName = file instanceof File ? file.name : 'upload';
      const nameLower = fileName.toLowerCase();
      const mime = (file.type || '').split(';')[0].trim().toLowerCase();

      // 2a. Text transcripts (.txt/.vtt/.srt or any text/* MIME)
      if (
        nameLower.endsWith('.txt') ||
        nameLower.endsWith('.vtt') ||
        nameLower.endsWith('.srt') ||
        mime.startsWith('text/')
      ) {
        if (file.size > MAX_TEXT_TRANSCRIPT_BYTES) {
          throw new PayloadTooLargeError('Transcript file is too large.');
        }
        const text = await file.text();
        const parsed = parseTextTranscript(text, defaultSpeaker);
        if (!parsed.length) {
          throw new ValidationError('Uploaded transcript file was empty.');
        }
        const inserted = await appendTranscriptSegments(noteId, parsed);
        publishWorkspaceEvent(user.id, { resource: 'transcript', id: noteId, clientId });
        return NextResponse.json({ segments: inserted }, { status: 201 });
      }

      // 2b. Audio transcription: Whisper first, multimodal chat fallback.
      // Gated by the transcription service (text/VTT transcript uploads stay
      // available as manual data entry).
      assertServiceAllowed(user, 'transcription');
      const aiConfig = await getAiConfigFromDb();
      try {
        await validateAiEndpoint(aiConfig.endpointUrl, aiConfig.provider);
      } catch {
        throw new ValidationError('AI endpoint is not allowed.');
      }

      const transcriptionUrl = deriveAudioTranscriptionUrl(aiConfig.endpointUrl);
      const chatUrls = deriveChatCompletionsUrls(aiConfig.endpointUrl || '');
      if (!transcriptionUrl && chatUrls.length === 0) {
        throw new HttpError(
          400,
          'Configure an AI endpoint in Admin -> AI Configuration to transcribe audio, or upload a .vtt/.srt/.txt transcript.'
        );
      }

      const apiKeys = getCandidateApiKeys(aiConfig);
      let segmentsToInsert: Array<{ speaker: string; startMs: number; text: string }> = [];
      let whisperStatus = 0;
      let whisperDetail = '';

      if (transcriptionUrl) {
        const whisper = await tryWhisper(
          file,
          fileName,
          transcriptionUrl,
          aiConfig,
          apiKeys,
          defaultSpeaker,
          languageHint
        );
        if (whisper.ok) {
          segmentsToInsert = whisper.segments;
        } else {
          whisperStatus = whisper.status;
          whisperDetail = whisper.detail;
        }
      }

      if (segmentsToInsert.length === 0 && chatUrls.length > 0) {
        const multimodal = await tryMultimodal(
          file,
          fileName,
          mime,
          chatUrls,
          aiConfig,
          apiKeys,
          defaultSpeaker,
          languageHint
        );
        if (multimodal.segments.length > 0) {
          segmentsToInsert = multimodal.segments;
        } else {
          console.error('[transcript] Audio transcription failed', {
            whisperStatus,
            whisperDetail: whisperDetail.slice(0, 200),
            multimodalDetail: multimodal.detail.slice(0, 200),
          });
          throw new HttpError(502, 'Transcription failed. Check the admin AI configuration.');
        }
      } else if (segmentsToInsert.length === 0) {
        console.error('[transcript] Whisper transcription failed', {
          whisperStatus,
          whisperDetail: whisperDetail.slice(0, 200),
        });
        throw new HttpError(502, 'Transcription failed. Check the admin AI configuration.');
      }

      if (!segmentsToInsert.length) {
        throw new HttpError(502, 'Transcription failed. Check the admin AI configuration.');
      }

      const inserted = await appendTranscriptSegments(noteId, segmentsToInsert);
      publishWorkspaceEvent(user.id, { resource: 'transcript', id: noteId, clientId });
      return NextResponse.json({ segments: inserted }, { status: 201 });
    }

    throw new HttpError(415, 'Unsupported content type.');
  } catch (err) {
    return apiError(err);
  }
}

/**
 * Apply user-approved transcript corrections in one batch.
 *
 * Each correction includes the `original` text the user reviewed; the update
 * only applies when the stored segment still has that exact text, so a
 * concurrent edit is never silently overwritten. Corrections that no longer
 * match are reported back in `skipped` instead of failing the whole batch.
 */
export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    const noteId = parseUuidParam((await context.params).id, 'id');
    const clientId = req.headers.get('x-folio-client-id') || undefined;

    await ensureDatabaseReady();
    const note = await assertNoteOwned(getPool(), user.id, noteId);
    if (note.is_private) {
      throw new HttpError(
        403,
        'This note is privacy-locked. Unlock it before modifying or uploading transcripts.'
      );
    }

    await enforceRateLimitAsync(req, 'transcript:patch', { max: 30, windowMs: 60_000 });
    const body = await readJson(req, transcriptCorrectionsApplySchema, 2 * 1024 * 1024);

    const result = await withTransaction(async (client) => {
      const updated: Array<{
        id: string;
        speaker: string;
        startMs: number;
        time: string;
        text: string;
      }> = [];
      const skipped: Array<{ segmentId: string; reason: string }> = [];

      for (const correction of body.corrections) {
        const res = await client.query<{
          id: string;
          speaker: string;
          start_ms: number;
          text: string;
        }>(
          `UPDATE transcript_segments
           SET text = $1
           WHERE id = $2 AND note_id = $3 AND user_id = $4 AND text = $5
           RETURNING id, speaker, start_ms, text`,
          [correction.corrected, correction.segmentId, noteId, user.id, correction.original]
        );
        const row = res.rows[0];
        if (row) {
          updated.push({
            id: row.id,
            speaker: row.speaker,
            startMs: row.start_ms,
            time: formatMsToTimestamp(row.start_ms),
            text: row.text,
          });
          continue;
        }
        // Explain why nothing changed: missing segment vs. text changed since review.
        const exists = await client.query<{ text: string }>(
          `SELECT text FROM transcript_segments
           WHERE id = $1 AND note_id = $2 AND user_id = $3`,
          [correction.segmentId, noteId, user.id]
        );
        skipped.push({
          segmentId: correction.segmentId,
          reason: exists.rows[0] ? 'text_changed' : 'not_found',
        });
      }

      if (updated.length > 0) {
        await client.query(
          `UPDATE notes SET updated_at = now() WHERE id = $1 AND user_id = $2`,
          [noteId, user.id]
        );
      }

      return { updated, skipped };
    });

    if (result.updated.length > 0) {
      publishWorkspaceEvent(user.id, { resource: 'transcript', id: noteId, clientId });
    }

    return NextResponse.json({
      ok: true,
      updated: result.updated,
      updatedCount: result.updated.length,
      skipped: result.skipped,
    });
  } catch (err) {
    return apiError(err);
  }
}
