import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { apiError, ValidationError } from '@/lib/api';
import { getFaviconForUrl } from '@/lib/favicon';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NOT_FOUND_HEADERS = {
  'Cache-Control': 'public, max-age=600',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * GET /api/favicon?url=<page url>
 * Serves the website's real favicon (from /favicon.ico or the page's
 * <link rel="icon">) through the server, so the browser never contacts
 * third-party favicon services and cited domains stay private. Only image
 * bytes are returned; anything else is a 404.
 */
export async function GET(req: Request) {
  try {
    await requireServiceUser('web_search');
    const raw = new URL(req.url).searchParams.get('url') || '';
    if (!raw || raw.length > 2048) throw new ValidationError('A url parameter is required.');
    let pageUrl: URL;
    try {
      pageUrl = new URL(raw);
    } catch {
      throw new ValidationError('Invalid url.');
    }
    if (pageUrl.protocol !== 'http:' && pageUrl.protocol !== 'https:') {
      throw new ValidationError('Only http and https URLs are supported.');
    }

    const icon = await getFaviconForUrl(pageUrl.toString());
    if (!icon) {
      return new Response(null, { status: 404, headers: NOT_FOUND_HEADERS });
    }
    return new Response(new Uint8Array(icon.data), {
      headers: {
        'Content-Type': icon.contentType,
        'Content-Length': String(icon.data.length),
        'X-Content-Type-Options': 'nosniff',
        // SVG favicons are sandboxed like an image; no scripts, no subresources.
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
      },
    });
  } catch (err) {
    return apiError(err);
  }
}
