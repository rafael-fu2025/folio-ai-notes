import { NextResponse } from 'next/server';
import { getCurrentUserId } from '@/lib/auth';
import { withTransaction } from '@/lib/db';
import {
  getAiConfigFromDb,
  resolveNotebookIdByName,
  syncNoteDerivedTables,
} from '@/lib/workspaceRepo';
import { deriveChatCompletionsUrls, getCandidateApiKeys, isKeyFailoverError } from '@/lib/ai/provider';
import { Note, NoteType } from '@/lib/types';
import { publishWorkspaceEvent } from '@/lib/realtime';

function decodeHtml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

function extractYouTubeId(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtu.be')) {
      return u.pathname.replace(/^\//, '').split('/')[0] || null;
    }
    if (u.hostname.includes('youtube.com')) {
      return u.searchParams.get('v') || u.pathname.split('/shorts/')[1]?.split('/')[0] || null;
    }
  } catch {
    return null;
  }
  return null;
}

async function createImportedNote(
  userId: string,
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
    const notebookId = await resolveNotebookIdByName(client, opts.folder, userId);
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
       RETURNING id, notebook_id, title, note_type, content_md, properties, tags, is_pinned, is_archived, is_private, created_at, updated_at`,
      [
        userId,
        notebookId,
        opts.title,
        opts.type,
        opts.content,
        JSON.stringify(opts.properties),
        opts.tags,
      ]
    );
    const r = res.rows[0];
    await syncNoteDerivedTables(client, r.id, r.content_md, r.title, userId);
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
      isPrivate: r.is_private,
      hasTranscript: false,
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
    const userId = await getCurrentUserId();
    const contentType = req.headers.get('content-type') || '';

    // 1. Photo / Document OCR via Vision-capable global AI endpoint
    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        return NextResponse.json({ error: 'Select an image or document photo to scan.' }, { status: 400 });
      }
      if (!file.type.startsWith('image/')) {
        return NextResponse.json(
          { error: 'Please upload a photo or screenshot (PNG, JPG, WebP) for text reading.' },
          { status: 400 }
        );
      }
      if (file.size > 10 * 1024 * 1024) {
        return NextResponse.json({ error: 'Image must be under 10 MB.' }, { status: 400 });
      }

      const aiConfig = await getAiConfigFromDb();
      const urls = deriveChatCompletionsUrls(aiConfig.endpointUrl || '');
      if (urls.length === 0) {
        return NextResponse.json(
          { error: 'AI has not been configured by your workspace admin yet.' },
          { status: 400 }
        );
      }

      const buf = Buffer.from(await file.arrayBuffer());
      const dataUrl = `data:${file.type};base64,${buf.toString('base64')}`;

      const apiKeys = getCandidateApiKeys(aiConfig);
      let extracted = '';
      let lastErr = 'Vision endpoint did not return text.';

      for (const endpoint of urls) {
        let stopEndpointLoop = false;
        for (let k = 0; k < apiKeys.length; k++) {
          const key = apiKeys[k];
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (key) {
            headers.Authorization = `Bearer ${key}`;
          }
          const res = await fetch(endpoint, {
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
                    { type: 'text', text: 'Read and transcribe all text from this image into clean Markdown.' },
                    { type: 'image_url', image_url: { url: dataUrl } },
                  ],
                },
              ],
            }),
          });

          if (res.ok) {
            const data = (await res.json()) as {
              choices?: Array<{ message?: { content?: string } }>;
            };
            extracted = data.choices?.[0]?.message?.content?.trim() || '';
            if (extracted) {
              stopEndpointLoop = true;
              break;
            }
          } else {
            const detail = await res.text().catch(() => '');
            lastErr = `Endpoint returned HTTP ${res.status}. Make sure the admin-configured model supports vision/images.`;
            if (isKeyFailoverError(res.status, detail) && k < apiKeys.length - 1) {
              continue;
            }
            if (res.status !== 404 && res.status !== 405) {
              stopEndpointLoop = true;
            }
            break;
          }
        }
        if (stopEndpointLoop || extracted) break;
      }

      if (!extracted) {
        return NextResponse.json({ error: lastErr }, { status: 502 });
      }

      const title = file.name.replace(/\.[^.]+$/, '') || 'Scanned Photo';
      const note = await createImportedNote(userId, {
        title,
        content: extracted,
        folder: 'Scans',
        type: 'Note',
        tags: ['ocr', 'scan'],
        properties: { sourceFile: file.name },
      });

      publishWorkspaceEvent(userId, { resource: 'note', id: note.id });
      return NextResponse.json({ ok: true, note, title: note.title, text: extracted });
    }

    // 2. Online video link import (YouTube or general video URL)
    if (contentType.includes('application/json')) {
      const { url } = (await req.json()) as { url?: string };
      const cleanUrl = (url || '').trim();
      if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
        return NextResponse.json({ error: 'Enter a valid http:// or https:// video link.' }, { status: 400 });
      }

      const ytId = extractYouTubeId(cleanUrl);
      let title = 'Imported Video';
      let description = '';
      let transcriptText = '';

      const pageRes = await fetch(cleanUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; FolioBot/1.0)',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        if (titleMatch?.[1]) {
          title = decodeHtml(titleMatch[1]).replace(/\s*-\s*YouTube\s*$/i, '').trim() || title;
        }
        const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
        if (descMatch?.[1]) {
          description = decodeHtml(descMatch[1]).trim();
        }

        if (ytId) {
          const capMatch = html.match(/"captionTracks":\s*(\[[\s\S]*?\])/);
          if (capMatch?.[1]) {
            try {
              const tracks = JSON.parse(capMatch[1]) as Array<{ baseUrl?: string; languageCode?: string }>;
              const chosen =
                tracks.find((t) => t.languageCode?.startsWith('en')) || tracks[0];
              if (chosen?.baseUrl) {
                const capRes = await fetch(chosen.baseUrl);
                if (capRes.ok) {
                  const xml = await capRes.text();
                  const lines = Array.from(xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g))
                    .map((m) => decodeHtml(m[1]).replace(/\s+/g, ' ').trim())
                    .filter(Boolean);
                  transcriptText = lines.join(' ');
                }
              }
            } catch {
              // captions optional
            }
          }
        }
      }

      const parts = [
        `Source: ${cleanUrl}`,
        description ? `\n## Overview\n${description}` : '',
        transcriptText
          ? `\n## Spoken Transcript\n${transcriptText}`
          : '\n> No public captions were found on this link. Add your own notes below or upload the audio file in the Transcript panel.',
      ].filter(Boolean);

      const content = parts.join('\n');
      const note = await createImportedNote(userId, {
        title,
        content,
        folder: 'Media',
        type: 'Research',
        tags: ['video'],
        properties: { sourceUrl: cleanUrl },
      });

      publishWorkspaceEvent(userId, { resource: 'note', id: note.id });
      return NextResponse.json({
        ok: true,
        note,
        title: note.title,
        content,
        hasCaptions: Boolean(transcriptText),
      });
    }

    return NextResponse.json({ error: 'Unsupported media import request.' }, { status: 415 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Media import failed';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
