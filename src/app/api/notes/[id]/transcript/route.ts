import { NextResponse } from 'next/server';
import { appendTranscriptSegments, getAiConfigFromDb } from '@/lib/workspaceRepo';
import { deriveAudioTranscriptionUrl, deriveChatCompletionsUrls, getCandidateApiKeys, isKeyFailoverError } from '@/lib/ai/provider';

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

      // Audio file: 1) try /audio/transcriptions (Whisper), 2) fall back to multimodal chat/completions input_audio
      const aiConfig = await getAiConfigFromDb();
      const transcriptionUrl = deriveAudioTranscriptionUrl(aiConfig.endpointUrl);
      const chatUrls = deriveChatCompletionsUrls(aiConfig.endpointUrl || '');
      if (!transcriptionUrl && chatUrls.length === 0) {
        return NextResponse.json(
          {
            error:
              'Configure an AI endpoint in Admin -> AI Configuration to transcribe audio, or upload a .vtt/.srt/.txt transcript.',
          },
          { status: 400 }
        );
      }

      const languageHint = String(form.get('language') || '').trim();
      const apiKeys = getCandidateApiKeys(aiConfig);
      const defaultSpeaker = speakerOverride || 'Speaker';
      let segmentsToInsert: Array<{ speaker: string; startMs: number; text: string }> = [];
      let whisperErr = '';

      if (transcriptionUrl) {
        let res: Response | null = null;
        let lastDetail = '';
        for (let k = 0; k < apiKeys.length; k++) {
          const forwardForm = new FormData();
          forwardForm.append('file', file, file.name);
          forwardForm.append('model', process.env.FOLIO_WHISPER_MODEL || 'whisper-1');
          if (languageHint) {
            forwardForm.append('language', languageHint);
          }
          const headers: Record<string, string> = {};
          if (apiKeys[k]) {
            headers.Authorization = `Bearer ${apiKeys[k]}`;
          }
          try {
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
          } catch (err) {
            lastDetail = err instanceof Error ? err.message : 'Network error';
            break;
          }
        }

        if (res && res.ok) {
          const data = (await res.json()) as {
            text?: string;
            segments?: Array<{ start?: number; text?: string }>;
          };
          segmentsToInsert =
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
        } else {
          whisperErr = `HTTP ${res?.status ?? 502}${lastDetail ? `: ${lastDetail.slice(0, 140)}` : ''}`;
        }
      }

      // Fallback: multimodal chat/completions with input_audio (supported by Gemini, GPT-4o-audio, OpenRouter, etc.)
      if (segmentsToInsert.length === 0 && chatUrls.length > 0) {
        const audioBuf = Buffer.from(await file.arrayBuffer());
        const audioBase64 = audioBuf.toString('base64');
        const ext = file.name.toLowerCase().endsWith('.mp3')
          ? 'mp3'
          : file.name.toLowerCase().endsWith('.wav')
          ? 'wav'
          : file.type.includes('mp3') || file.type.includes('mpeg')
          ? 'mp3'
          : 'wav';

        let multimodalErr = '';
        for (const chatUrl of chatUrls) {
          let stopUrlLoop = false;
          for (let k = 0; k < apiKeys.length; k++) {
            const headers: Record<string, string> = { 'Content-Type': 'application/json' };
            if (apiKeys[k]) {
              headers.Authorization = `Bearer ${apiKeys[k]}`;
            }
            try {
              const mmRes = await fetch(chatUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify({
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
                          input_audio: {
                            data: audioBase64,
                            format: ext,
                          },
                        },
                      ],
                    },
                  ],
                }),
              });

              if (mmRes.ok) {
                const mmData = (await mmRes.json()) as {
                  choices?: Array<{ message?: { content?: string } }>;
                };
                const rawText = mmData.choices?.[0]?.message?.content?.trim() || '';
                if (rawText) {
                  const lines = rawText
                    .split(/\n+/)
                    .map((l) => l.trim())
                    .filter(Boolean);
                  segmentsToInsert = lines.map((line, idx) => ({
                    speaker: defaultSpeaker,
                    startMs: idx * 5000,
                    text: line,
                  }));
                  stopUrlLoop = true;
                  break;
                }
              } else {
                const detail = await mmRes.text().catch(() => '');
                multimodalErr = `HTTP ${mmRes.status}${detail ? `: ${detail.slice(0, 140)}` : ''}`;
                if (isKeyFailoverError(mmRes.status, detail) && k < apiKeys.length - 1) {
                  continue;
                }
                if (mmRes.status !== 404 && mmRes.status !== 405) {
                  stopUrlLoop = true;
                }
                break;
              }
            } catch (err) {
              multimodalErr = err instanceof Error ? err.message : 'Network error';
              break;
            }
          }
          if (stopUrlLoop || segmentsToInsert.length > 0) break;
        }

        if (segmentsToInsert.length === 0) {
          return NextResponse.json(
            {
              error: `Audio transcription failed. Whisper endpoint (${whisperErr || 'unavailable'}) and multimodal audio fallback (${multimodalErr || 'unsupported by current model'}) both failed. Switch to a provider that supports Whisper or audio input in Admin -> AI Configuration.`,
            },
            { status: 502 }
          );
        }
      } else if (segmentsToInsert.length === 0) {
        return NextResponse.json(
          {
            error: `Audio transcription endpoint (${transcriptionUrl}) returned ${whisperErr || 'empty text'}.`,
          },
          { status: 502 }
        );
      }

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
