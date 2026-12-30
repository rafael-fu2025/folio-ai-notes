import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson, ValidationError } from '@/lib/api';
import { webSearchConfigSchema } from '@/lib/validation';
import {
  getSerperEndpointOverride,
  getStoredWebSearchConfig,
  maskWebSearchConfig,
  saveWebSearchConfig,
} from '@/lib/webSearchConfig';
import { serperKeyFormatError, searchWeb, WebSearchError } from '@/lib/ai/webSearch';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await requireAdminUser();
    const cfg = await getStoredWebSearchConfig();
    return NextResponse.json({ webSearch: maskWebSearchConfig(cfg) });
  } catch (err) {
    return apiError(err);
  }
}

/** Validate every typed key (primary + backups) so a wrong-provider key is rejected. */
function validateTypedKeys(primary: string, backups: string[]): string | null {
  const all = [primary, ...backups].filter(Boolean);
  for (let i = 0; i < all.length; i++) {
    const err = serperKeyFormatError(all[i]);
    if (err) return all.length > 1 ? `Key #${i + 1}: ${err}` : err;
  }
  return null;
}

export async function PUT(req: Request) {
  try {
    assertSameOrigin(req);
    await requireAdminUser();
    const body = await readJson(req, webSearchConfigSchema, 100_000);
    // Reject an obvious wrong-provider key (e.g. a Groq `gsk_…` key) instead of
    // saving something Serper will always reject. Blank keeps the stored key.
    const typed = typeof body.serperApiKey === 'string' ? body.serperApiKey.trim() : '';
    const typedBackups = (body.serperApiKeys || []).map((k) => k.trim()).filter(Boolean);
    const formatError = validateTypedKeys(typed, typedBackups);
    if (formatError) throw new ValidationError(formatError);
    const saved = await saveWebSearchConfig(body);
    return NextResponse.json({ ok: true, webSearch: maskWebSearchConfig(saved) });
  } catch (err) {
    return apiError(err);
  }
}

/**
 * POST — test the given (unsaved) key(s), or the stored keys, with a live
 * one-result search. With several keys, each is tried in order (the same
 * rotation a real search uses) and the first working key wins.
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    const body = await readJson(req, webSearchConfigSchema, 100_000);
    const typed = typeof body.serperApiKey === 'string' ? body.serperApiKey.trim() : '';
    const typedBackups = (body.serperApiKeys || []).map((k) => k.trim()).filter(Boolean);
    const formatError = validateTypedKeys(typed, typedBackups);
    if (formatError) {
      return NextResponse.json({ ok: false, message: formatError }, { status: 400 });
    }
    const stored = await getStoredWebSearchConfig();
    // Typed keys replace the stored ones for this test; blank tests what is stored.
    const primary = typed || (typedBackups.length > 0 ? '' : stored.serperApiKey);
    const backups = typedBackups.length > 0 ? typedBackups : typed ? [] : stored.serperApiKeys;
    const keys = [primary, ...backups].filter(Boolean);
    if (keys.length === 0) {
      return NextResponse.json(
        { ok: false, message: 'Enter a Serper API key first.' },
        { status: 400 }
      );
    }
    try {
      // Use the same endpoint override as the chat route (self-hosted proxy / tests).
      const override = getSerperEndpointOverride();
      const res = await searchWeb('test', 1, {
        apiKeys: keys,
        keyStrategy: body.keyStrategy ?? stored.keyStrategy,
        telemetry: { userId: admin.id, feature: 'web_search' },
        ...(override ? override : {}),
      });
      const first = res.results[0];
      return NextResponse.json({
        ok: true,
        message: `Serper key${keys.length > 1 ? `s (${keys.length})` : ''} work${
          keys.length > 1 ? '' : 's'
        } — ${res.results.length} result${res.results.length === 1 ? '' : 's'} returned${
          first ? ` ("${first.title.slice(0, 60)}")` : ''
        }.`,
      });
    } catch (err) {
      if (err instanceof WebSearchError) {
        return NextResponse.json({ ok: false, message: err.message }, { status: 400 });
      }
      throw err;
    }
  } catch (err) {
    return apiError(err);
  }
}
