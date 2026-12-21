import * as cheerio from 'cheerio';
import { NextResponse } from 'next/server';
import {
  HttpError,
  ValidationError,
  apiError,
  assertSameOrigin,
  readJson,
} from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { withTransaction } from '@/lib/db';
import { enforceRateLimit } from '@/lib/rateLimit';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { safeFetchBuffer, UnsafeUrlError, validateOutboundUrl } from '@/lib/safeFetch';
import { assertNoteCapacity } from '@/lib/tierGuards';
import { clipCreateSchema } from '@/lib/validation';
import { resolveNotebookIdByName, syncNoteDerivedTables } from '@/lib/workspaceRepo';

export const dynamic = 'force-dynamic';

interface DomNode {
  type?: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: DomNode[];
}

const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'nav',
  'footer',
  'aside',
  'header',
  'iframe',
  'form',
  'button',
  'template',
  'canvas',
  'object',
  'embed',
  'select',
  'textarea',
  'input',
]);

const BLOCK_TAGS = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'figure',
  'figcaption',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'ul',
  'ol',
  'dl',
  'dt',
  'dd',
  'details',
  'summary',
]);

function collectRawText(node: DomNode): string {
  if (node.type === 'text') return node.data || '';
  if (!node.children) return '';
  return node.children.map(collectRawText).join('');
}

function serializeNode(node: DomNode, baseUrl: string): string {
  if (node.type === 'text') {
    return (node.data || '').replace(/\s+/g, ' ');
  }
  if (node.type === 'comment' || node.type === 'directive' || node.type === 'cdata') {
    return '';
  }

  const tag = (node.name || '').toLowerCase();
  const children = node.children || [];

  if (tag && SKIP_TAGS.has(tag)) return '';
  if (tag === 'br') return '\n';
  if (tag === 'hr') return '\n\n---\n\n';

  if (tag === 'pre') {
    const raw = collectRawText(node).replace(/\r\n?/g, '\n').trim();
    return `\n\n\`\`\`\n${raw}\n\`\`\`\n\n`;
  }

  if (tag === 'a') {
    const href = node.attribs?.href;
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!href) return text;
    let absolute: string | null = null;
    try {
      const resolved = new URL(href, baseUrl);
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
        absolute = resolved.toString();
      }
    } catch {
      absolute = null;
    }
    if (!absolute) return text;
    if (!text) return absolute;
    return `[${text}](${absolute})`;
  }

  if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
    const level = Number(tag[1]);
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return `\n\n${'#'.repeat(level)} ${text}\n\n`;
  }

  if (tag === 'h4' || tag === 'h5' || tag === 'h6') {
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return `\n\n${text}\n\n`;
  }

  if (tag === 'li') {
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return `\n- ${text}\n`;
  }

  if (tag === 'blockquote') {
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!text) return '';
    return `\n\n${text
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')}\n\n`;
  }

  if (tag === 'td' || tag === 'th') {
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    return text ? `${text} | ` : '';
  }

  if (tag === 'img') return '';

  const inner = children.map((c) => serializeNode(c, baseUrl)).join('');
  if (tag && BLOCK_TAGS.has(tag)) {
    return `\n\n${inner}\n\n`;
  }
  return inner;
}

function extractClippedPage(
  html: string,
  sourceUrl: string,
  baseUrl: string
): { title: string; markdown: string } {
  const $ = cheerio.load(html);

  const ogTitle =
    $('meta[property="og:title"]').attr('content') ||
    $('meta[name="og:title"]').attr('content');
  const rawTitle = ((ogTitle || $('title').first().text()) || '').replace(/\s+/g, ' ').trim();
  const title = (rawTitle || sourceUrl).slice(0, 140);

  const article = $('article').first();
  const main = $('main').first();
  const body = $('body').first();

  let rootNode: DomNode | undefined;
  if (article.length) {
    rootNode = article.get(0) as unknown as DomNode;
  } else if (main.length) {
    rootNode = main.get(0) as unknown as DomNode;
  } else if (body.length) {
    rootNode = body.get(0) as unknown as DomNode;
  } else {
    rootNode = $.root().get(0) as unknown as DomNode;
  }

  let markdownBody = rootNode ? serializeNode(rootNode, baseUrl) : '';
  markdownBody = markdownBody
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 20_000);

  const date = new Date().toISOString().slice(0, 10);
  const markdown = `> Clipped from [${sourceUrl}](${sourceUrl}) on ${date}\n\n${
    markdownBody || '(No readable text found.)'
  }`;
  return { title, markdown };
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    assertSameOrigin(req);
    enforceRateLimit(req, 'clip', { max: 20, windowMs: 60_000 });

    const body = await readJson(req, clipCreateSchema, 2 * 1024 * 1024);

    let parsedUrl: URL;
    try {
      parsedUrl = await validateOutboundUrl(body.url, { allowLocal: false });
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw new ValidationError(err.message);
      throw err;
    }
    const sourceUrl = parsedUrl.toString();

    let result;
    try {
      result = await safeFetchBuffer(sourceUrl, {
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
        allowedContentTypes: ['text/html', 'text/plain', 'application/xhtml+xml'],
        allowLocal: false,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; FolioWebClipper/1.0)',
          Accept: 'text/html, text/plain, application/xhtml+xml',
        },
      });
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw new ValidationError(err.message);
      console.error('[clip] Fetch failed:', err instanceof Error ? err.message : 'unknown');
      throw new HttpError(502, 'Could not fetch page.');
    }

    if (!result.ok) {
      throw new HttpError(502, `Could not fetch page (HTTP ${result.status}).`);
    }

    const { title, markdown } = extractClippedPage(
      result.text,
      sourceUrl,
      result.finalUrl || sourceUrl
    );
    const folder = (body.folder || '').trim() || 'Reading';
    const properties = { sourceUrl, domain: parsedUrl.hostname };
    const tags = ['web-clip'];

    const note = await withTransaction(async (client) => {
      await assertNoteCapacity(client, user);
      const notebookId = await resolveNotebookIdByName(client, folder, user.id);

      const inserted = await client.query<{
        id: string;
        notebook_id: string | null;
        title: string;
        note_type: string;
        content_md: string;
        properties: Record<string, unknown>;
        tags: string[];
        is_pinned: boolean;
        is_archived: boolean;
        is_private: boolean;
        created_at: Date;
        updated_at: Date;
      }>(
        `INSERT INTO notes (user_id, notebook_id, title, note_type, content_md, properties, tags)
         VALUES ($1, $2, $3, 'Web Clip', $4, $5::jsonb, $6::text[])
         RETURNING id, notebook_id, title, note_type, content_md, properties, tags,
                   is_pinned, is_archived, is_private, created_at, updated_at`,
        [user.id, notebookId, title, markdown, JSON.stringify(properties), tags]
      );
      const row = inserted.rows[0];
      await syncNoteDerivedTables(client, row.id, row.content_md, row.title, user.id);

      return {
        id: row.id,
        title: row.title,
        notebookId: row.notebook_id,
        folder,
        type: row.note_type,
        properties: row.properties ?? properties,
        tags: row.tags ?? tags,
        pinned: row.is_pinned,
        archived: row.is_archived,
        isPrivate: Boolean(row.is_private),
        hasTranscript: false,
        hasAudio: false,
        transcript: [],
        snapshots: [],
        createdAt: new Date(row.created_at).getTime(),
        updatedAt: new Date(row.updated_at).getTime(),
        content: row.content_md,
      };
    });

    publishWorkspaceEvent(user.id, {
      resource: 'note',
      id: note.id,
      clientId: req.headers.get('x-folio-client-id'),
    });

    return NextResponse.json({ ok: true, note }, { status: 201 });
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      return apiError(new ValidationError(err.message));
    }
    return apiError(err);
  }
}
