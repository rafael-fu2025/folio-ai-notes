import { parse as parseHtml } from 'node-html-parser';
import { NextResponse } from 'next/server';
import {
  HttpError,
  PayloadTooLargeError,
  ValidationError,
  apiError,
  assertSameOrigin,
  readFormDataWithLimit,
  readJson,
} from '@/lib/api';
import { withTransaction } from '@/lib/db';
import { enforceRateLimitAsync, enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { publishWorkspaceEvent } from '@/lib/realtime';
import {
  safeFetchBuffer,
  UnsafeUrlError,
  validateAiEndpoint,
  validateOutboundUrl,
  type SafeFetchResult,
} from '@/lib/safeFetch';
import { assertNoteCapacity } from '@/lib/tierGuards';
import { mediaVideoImportSchema } from '@/lib/validation';
import {
  deriveChatCompletionsUrls,
  getCandidateApiKeys,
  isKeyFailoverError,
} from '@/lib/ai/provider';
import {
  getAiConfigFromDb,
  resolveNotebookIdByName,
  syncNoteDerivedTables,
} from '@/lib/workspaceRepo';
import type { AuthUser, Note, NoteType } from '@/lib/types';
import { assertServiceAllowed, requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

const MAX_OCR_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_CAPTION_BYTES = 2 * 1024 * 1024;
const MAX_AI_RESPONSE_BYTES = 5 * 1024 * 1024;

const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

function decodeEntities(input: string): string {
  return input
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&amp;/gi, '&');
}

function extractYouTubeId(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtu.be')) {
      return u.pathname.replace(/^\//, '').split('/')[0] || null;
    }
    if (u.hostname.includes('youtube.com')) {
      return (
        u.searchParams.get('v') ||
        u.pathname.split('/shorts/')[1]?.split('/')[0] ||
        u.pathname.split('/embed/')[1]?.split('/')[0] ||
        null
      );
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchYouTubeCaptions(html: string): Promise<string> {
  const capMatch = html.match(/"captionTracks":\s*(\[[\s\S]*?\])/);
  if (!capMatch?.[1]) return '';

  let tracks: Array<{ baseUrl?: string; languageCode?: string; kind?: string }>;
  try {
    tracks = JSON.parse(capMatch[1]) as Array<{
      baseUrl?: string;
      languageCode?: string;
      kind?: string;
    }>;
  } catch {
    return '';
  }
  if (!Array.isArray(tracks) || tracks.length === 0) return '';

  const chosen =
    tracks.find(
      (t) =>
        typeof t.languageCode === 'string' &&
        t.languageCode.toLowerCase().startsWith('en') &&
        t.kind !== 'asr'
    ) ||
    tracks.find(
      (t) => typeof t.languageCode === 'string' && t.languageCode.toLowerCase().startsWith('en')
    ) ||
    tracks[0];

  if (!chosen?.baseUrl) return '';

  try {
    const capResult = await safeFetchBuffer(chosen.baseUrl, {
      timeoutMs: 15_000,
      maxBytes: MAX_CAPTION_BYTES,
      allowLocal: false,
      allowedContentTypes: ['text/xml', 'application/xml', 'text/plain', 'text/vtt'],
    });
    if (!capResult.ok) return '';
    const lines = Array.from(capResult.text.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/gi))
      .map((m) => decodeEntities(m[1]).replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    return lines.join(' ');
  } catch {
    // Captions are optional; a caption failure must not fail the whole import.
    return '';
  }
}

async function createImportedNote(
  user: AuthUser,
  opts: {
    title: string;
    content: string;
    folder: string;
    type: NoteType;
    tags: string[];
    properties: Record<string, string>;
  }
): Promise<Note> {
  return withTransaction<Note>(async (client) => {
    await assertNoteCapacity(client, user);
    const notebookId = await resolveNotebookIdByName(client, opts.folder, user.id);
    const res = await client.query<{
      id: string;
      notebook_id: string | null;
      title: string;
      note_type: NoteType;
      content_md: string;
      properties: Record<string, string>;
      tags: string[];
      is_pinned: boolean;
      is_archived: boolean;
      is_private: boolean;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, properties, tags, is_pinned)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], false)
       RETURNING id, notebook_id, title, note_type, content_md, properties, tags,
                 is_pinned, is_archived, is_private, created_at, updated_at`,
      [
        user.id,
        notebookId,
        opts.title,
        opts.type,
        opts.content,
        JSON.stringify(opts.properties),
        opts.tags,
      ]
    );
    const r = res.rows[0];
    await syncNoteDerivedTables(client, r.id, r.content_md, r.title, user.id);
    return {
      id: r.id,
      title: r.title,
      notebookId: r.notebook_id,
      folder: opts.folder,
      type: r.note_type,
      properties: r.properties ?? {},
      tags: r.tags ?? [],
      pinned: r.is_pinned,
      archived: r.is_archived,
      isPrivate: Boolean(r.is_private),
      hasTranscript: false,
      hasAudio: false,
      transcript: [],
      snapshots: [],
      createdAt: new Date(r.created_at).getTime(),
      updatedAt: new Date(r.updated_at).getTime(),
      content: r.content_md,
    };
  });
}

export async function POST(req: Request) {
  try {
    const user = await requireServiceUser('imports');
    assertSameOrigin(req);
    await enforceRateLimitAsync(req, 'media-import', { max: 20, windowMs: 60_000 });
    await enforceRateLimitKeyAsync(`media-import:user:${user.id}`, { max: 20, windowMs: 60_000 });

    const contentType = (req.headers.get('content-type') || '').toLowerCase();

    // 1. Photo / Document OCR via a vision-capable global AI endpoint
    if (contentType.includes('multipart/form-data')) {
      // OCR invokes the global AI provider and consumes AI credits; require AI access too (F-18).
      assertServiceAllowed(user, 'ai');
      const form = await readFormDataWithLimit(req, MAX_OCR_IMAGE_BYTES);

      const fileValue = form.get('file');
      if (!(fileValue instanceof Blob)) {
        throw new ValidationError('Select an image or document photo to scan.');
      }
      const file = fileValue;
      const mime = (file.type || '').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_IMAGE_TYPES.has(mime)) {
        throw new ValidationError('Please upload a PNG, JPG, WebP, or GIF image.');
      }
      if (file.size === 0) {
        throw new ValidationError('Image file is empty.');
      }
      if (file.size > MAX_OCR_IMAGE_BYTES) {
        throw new PayloadTooLargeError('Image must be under 10 MB.');
      }

      const aiConfig = await getAiConfigFromDb();
      try {
        await validateAiEndpoint(aiConfig.endpointUrl, aiConfig.provider);
      } catch {
        throw new ValidationError('AI endpoint is not allowed.');
      }

      const urls = deriveChatCompletionsUrls(aiConfig.endpointUrl || '');
      if (urls.length === 0) {
        throw new HttpError(400, 'AI has not been configured by your workspace admin yet.');
      }

      const buf = Buffer.from(await file.arrayBuffer());
      if (buf.length === 0) {
        throw new ValidationError('Image file is empty.');
      }
      const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      const apiKeys = getCandidateApiKeys(aiConfig);
      const allowLocal = aiConfig.provider === 'local';

      let extracted = '';
      let lastStatus = 0;

      for (const endpoint of urls) {
        let stopEndpointLoop = false;
        for (let k = 0; k < apiKeys.length; k++) {
          const key = apiKeys[k];
          const headers: Record<string, string> = { 'content-type': 'application/json' };
          if (key) headers.Authorization = `Bearer ${key}`;

          let result: SafeFetchResult;
          try {
            result = await safeFetchBuffer(endpoint, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                model: aiConfig.model,
                temperature: 0.1,
                messages: [
                  {
                    role: 'system',
                    content:
                      'You are Folio OCR. Extract all readable text, lists, tables, and handwritten notes from the image cleanly as Markdown. Preserve headings and bullet points. Do not add commentary.',
                  },
                  {
                    role: 'user',
                    content: [
                      {
                        type: 'text',
                        text: 'Read and transcribe all text from this image into clean Markdown.',
                      },
                      { type: 'image_url', image_url: { url: dataUrl } },
                    ],
                  },
                ],
              }),
              allowLocal,
              timeoutMs: 120_000,
              maxBytes: MAX_AI_RESPONSE_BYTES,
              allowedContentTypes: ['application/json'],
            });
          } catch (err) {
            lastStatus = 502;
            console.error(
              '[media-import] OCR request failed:',
              err instanceof Error ? err.message : 'unknown'
            );
            break;
          }

          if (result.ok) {
            let content = '';
            try {
              const data = JSON.parse(result.text) as {
                choices?: Array<{ message?: { content?: string }; text?: string }>;
                message?: { content?: string };
              };
              content = (
                data.choices?.[0]?.message?.content ||
                data.choices?.[0]?.text ||
                data.message?.content ||
                ''
              ).trim();
            } catch {
              content = '';
            }
            if (content) {
              extracted = content;
              stopEndpointLoop = true;
              break;
            }
            lastStatus = 502;
            break;
          }

          lastStatus = result.status;
          const detail = result.text.slice(0, 500);
          if (isKeyFailoverError(result.status, detail) && k < apiKeys.length - 1) {
            continue;
          }
          if (result.status !== 404 && result.status !== 405) {
            stopEndpointLoop = true;
          }
          break;
        }
        if (stopEndpointLoop || extracted) break;
      }

      if (!extracted) {
        console.error('[media-import] OCR failed with upstream status', lastStatus);
        throw new HttpError(502, 'OCR failed. Make sure the admin-configured model supports images.');
      }

      const rawName = file instanceof File ? file.name : 'Scanned Photo';
      const title =
        rawName.replace(/\.[^.]+$/, '').trim().slice(0, 200) || 'Scanned Photo';

      const note = await createImportedNote(user, {
        title,
        content: extracted,
        folder: 'Scans',
        type: 'Note',
        tags: ['ocr', 'scan'],
        properties: { sourceFile: rawName },
      });

      publishWorkspaceEvent(user.id, {
        resource: 'note',
        id: note.id,
        clientId: req.headers.get('x-folio-client-id'),
      });
      return NextResponse.json({ ok: true, note, title: note.title, text: extracted });
    }

    // 2. Online video link import (YouTube or general video URL)
    if (contentType.includes('application/json')) {
      const body = await readJson(req, mediaVideoImportSchema, 64 * 1024);

      let parsedUrl: URL;
      try {
        parsedUrl = await validateOutboundUrl(body.url, { allowLocal: false });
      } catch (err) {
        if (err instanceof UnsafeUrlError) throw new ValidationError(err.message);
        throw err;
      }
      const cleanUrl = parsedUrl.toString();

      let pageResult: SafeFetchResult;
      try {
        pageResult = await safeFetchBuffer(cleanUrl, {
          timeoutMs: 15_000,
          maxBytes: MAX_PAGE_BYTES,
          allowLocal: false,
          allowedContentTypes: ['text/html', 'text/plain', 'application/xhtml+xml'],
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; FolioBot/1.0)',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });
      } catch (err) {
        if (err instanceof UnsafeUrlError) throw new ValidationError(err.message);
        console.error(
          '[media-import] Page fetch failed:',
          err instanceof Error ? err.message : 'unknown'
        );
        throw new HttpError(502, 'Could not fetch video page.');
      }

      if (!pageResult.ok) {
        throw new HttpError(502, `Could not fetch video page (HTTP ${pageResult.status}).`);
      }

      const doc = parseHtml(pageResult.text, {
        blockTextElements: { script: false, style: false, noscript: false },
      });
      let title = (doc.querySelector('title')?.text || '').replace(/\s+/g, ' ').trim();
      title = title.replace(/\s*-\s*YouTube\s*$/i, '').trim() || 'Imported Video';
      title = title.slice(0, 300);

      const rawDescription =
        doc.querySelector('meta[name="description"]')?.getAttribute('content') ||
        doc.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
        '';
      const description = rawDescription.replace(/\s+/g, ' ').trim().slice(0, 2000);

      const ytId = extractYouTubeId(cleanUrl);
      let transcriptText = '';
      if (ytId) {
        transcriptText = await fetchYouTubeCaptions(pageResult.text);
      }

      const parts = [
        `Source: ${cleanUrl}`,
        description ? `\n## Overview\n${description}` : '',
        transcriptText
          ? `\n## Spoken Transcript\n${transcriptText}`
          : '\n> No public captions were found on this link. Add your own notes below or upload the audio file in the Transcript panel.',
      ].filter(Boolean);

      const content = parts.join('\n');
      const note = await createImportedNote(user, {
        title,
        content,
        folder: 'Media',
        type: 'Research',
        tags: ['video'],
        properties: { sourceUrl: cleanUrl },
      });

      publishWorkspaceEvent(user.id, {
        resource: 'note',
        id: note.id,
        clientId: req.headers.get('x-folio-client-id'),
      });
      return NextResponse.json({
        ok: true,
        note,
        title: note.title,
        content,
        hasCaptions: Boolean(transcriptText),
      });
    }

    throw new HttpError(415, 'Unsupported media import request.');
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      return apiError(new ValidationError(err.message));
    }
    return apiError(err);
  }
}
