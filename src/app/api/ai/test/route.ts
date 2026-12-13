import { NextResponse } from 'next/server';
import { AiConfig } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';

export async function POST(req: Request) {
  try {
    const { aiConfig } = (await req.json()) as { aiConfig: AiConfig };
    if (aiConfig.provider === 'builtin') {
      return NextResponse.json({
        ok: true,
        message: 'Built-in local heuristic engine is active and ready offline.',
      });
    }
    if (!aiConfig.endpointUrl.trim()) {
      return NextResponse.json({ ok: false, message: 'Enter an endpoint URL first.' }, { status: 400 });
    }
    const res = await requestOpenAICompatible(aiConfig, 'Reply with OK.', 'Connection health check');
    if (res.ok) {
      return NextResponse.json({
        ok: true,
        message: `Connected to ${aiConfig.model || 'endpoint'}: "${(res.text || 'OK').slice(0, 60)}"`,
      });
    }
    return NextResponse.json({
      ok: false,
      message: res.notice || 'Endpoint unreachable.',
    });
  } catch {
    return NextResponse.json({ ok: false, message: 'Failed to test endpoint.' }, { status: 400 });
  }
}
