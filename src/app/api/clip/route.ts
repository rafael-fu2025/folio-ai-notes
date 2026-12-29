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
import { enforceUserAndIpRateLimitAsync  } from '@/lib/rateLimit';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { safeFetchBuffer, UnsafeUrlError, validateOutboundUrl } from '@/lib/safeFetch';
import { assertNoteCapacity } from '@/lib/tierGuards';
import { clipCreateSchema } from '@/lib/validation';
import { resolveNotebookIdByName, syncNoteDerivedTables } from '@/lib/workspaceRepo';
import { extractReadablePage } from '@/lib/readablePage';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

function extractClippedPage(
  html: string,
  sourceUrl: string,
  _baseUrl: string
): { title: string; markdown: string } {
  const page = extractReadablePage(html, sourceUrl, { maxChars: 20_000 });
  const date = new Date().toISOString().slice(0, 10);
  const markdown = `> Clipped from [${sourceUrl}](${sourceUrl}) on ${date}\n\n${
    page.markdown || '(No readable text found.)'
  }`;
  return { title: page.title, markdown };
}


export async function POST(req: Request) {
  try {
    const user = await requireServiceUser('imports');
    assertSameOrigin(req);
    await enforceUserAndIpRateLimitAsync(req, user.id, 'clip', { max: 20, windowMs: 60_000 });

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
