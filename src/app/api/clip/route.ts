import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { resolveNotebookIdByName, syncNoteDerivedTables } from '@/lib/workspaceRepo';

function decodeEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function htmlToReadableMarkdown(html: string, fallbackUrl: string): { title: string; markdown: string } {
  const titleMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = decodeEntities((titleMatch?.[1] || fallbackUrl).replace(/\s+/g, ' ').trim()).slice(0, 140);

  // Prefer <article> or <main> if present
  const mainMatch =
    html.match(/<article[^>]*>([\s\S]*?)<\/article>/i) ||
    html.match(/<main[^>]*>([\s\S]*?)<\/main>/i) ||
    html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);

  let body = mainMatch ? mainMatch[1] : html;

  body = body
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<(nav|footer|aside|header)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n\n# $1\n\n')
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n\n## $1\n\n')
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n\n### $1\n\n')
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, '\n\n> $1\n\n')
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, '\n\n```\n$1\n```\n\n')
    .replace(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
    .replace(/<(p|div|br|tr)[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  const cleaned = decodeEntities(body)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 20000);

  const markdown = `> Clipped from [${fallbackUrl}](${fallbackUrl}) on ${new Date().toISOString().slice(0, 10)}\n\n${cleaned || 'No readable text could be extracted from this page.'}`;
  return { title, markdown };
}

export async function POST(req: Request) {
  try {
    const userId = await getCurrentUserId();
    const body = (await req.json()) as { url?: string; folder?: string };
    const rawUrl = (body.url || '').trim();

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        throw new Error('Only http and https URLs are supported.');
      }
    } catch {
      return NextResponse.json({ error: 'Enter a valid http:// or https:// URL.' }, { status: 400 });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(parsedUrl.toString(), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; FolioWebClipper/1.0)',
        Accept: 'text/html, text/plain, application/xhtml+xml',
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) {
      return NextResponse.json(
        { error: `Could not fetch page (HTTP ${res.status}).` },
        { status: 502 }
      );
    }

    const html = await res.text();
    const { title, markdown } = htmlToReadableMarkdown(html, parsedUrl.toString());
    const folder = (body.folder || '').trim() || 'Reading';

    const note = await withTransaction(async (client) => {
      const nbId = await resolveNotebookIdByName(client, folder, userId);
      const inserted = await client.query<{
        id: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, properties, tags)
         VALUES ($1, $2, $3, 'Web Clip', $4, $5::jsonb, $6::text[])
         RETURNING id, created_at, updated_at`,
        [
          userId,
          nbId,
          title,
          markdown,
          JSON.stringify({ sourceUrl: parsedUrl.toString(), domain: parsedUrl.hostname }),
          ['web-clip'],
        ]
      );
      const row = inserted.rows[0];
      await syncNoteDerivedTables(client, row.id, markdown, title, userId);
      return {
        id: row.id,
        title,
        notebookId: nbId,
        folder,
        type: 'Web Clip' as const,
        properties: { sourceUrl: parsedUrl.toString(), domain: parsedUrl.hostname },
        tags: ['web-clip'],
        pinned: false,
        archived: false,
        hasTranscript: false,
        hasAudio: false,
        transcript: [],
        snapshots: [],
        createdAt: new Date(row.created_at).getTime(),
        updatedAt: new Date(row.updated_at).getTime(),
        content: markdown,
      };
    });

    publishWorkspaceEvent(userId, { resource: 'note', id: note.id });
    return NextResponse.json({ ok: true, note }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to clip web page';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
