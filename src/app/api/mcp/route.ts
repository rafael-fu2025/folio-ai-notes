import { NextResponse } from 'next/server';
import { apiError, HttpError } from '@/lib/api';
import { handleMcpJsonRpc } from '@/lib/mcpServer';
import { authenticateMcpRequest } from '@/lib/mcpTokens';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const MAX_MCP_BODY_BYTES = 256 * 1024;

export async function GET() {
  return NextResponse.json(
    {
      error: 'Method not allowed. Send MCP JSON-RPC 2.0 requests via HTTP POST with Authorization: Bearer <token>.',
    },
    { status: 405, headers: { Allow: 'POST', 'Cache-Control': 'no-store' } }
  );
}

export async function POST(req: Request) {
  try {
    const auth = await authenticateMcpRequest(req);
    await enforceRateLimitKeyAsync(`mcp:token:${auth.tokenId}`, {
      max: 120,
      windowMs: 60_000,
    });

    const contentLength = Number(req.headers.get('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_MCP_BODY_BYTES) {
      throw new HttpError(413, 'MCP request payload too large.');
    }

    const rawText = await req.text();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_MCP_BODY_BYTES) {
      throw new HttpError(413, 'MCP request payload too large.');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON.' },
        },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const response = await handleMcpJsonRpc(auth, parsed);
    if (response === null) {
      return new NextResponse(null, { status: 202, headers: { 'Cache-Control': 'no-store' } });
    }
    return NextResponse.json(response, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return apiError(err);
  }
}
