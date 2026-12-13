import { requireAdminUser } from '@/lib/auth';
import { NextResponse } from 'next/server';
import { AiConfig } from '@/lib/types';
import { requestOpenAICompatible } from '@/lib/ai/provider';

export async function POST(req: Request) {
  try {
    const admin = await requireAdminUser();
    if (!admin) {
      return NextResponse.json({ ok: false, error: 'Admin access required.' }, { status: 403 });
    }
    const { aiConfig } = (await req.json()) as { aiConfig: AiConfig };
    if (!aiConfig?.endpointUrl?.trim()) {
      return NextResponse.json(
        { ok: false, message: 'Enter an OpenAI-compatible endpoint URL first.' },
        { status: 400 }
      );
    }
    const res = await requestOpenAICompatible(aiConfig, 'Reply with OK.', 'Connection health check');
    if (res.ok) {
      return NextResponse.json({
        ok: true,
        message: `Connected to ${aiConfig.model || 'endpoint'}: "${(res.text || 'OK').slice(0, 80)}"`,
      });
    }
    return NextResponse.json({
      ok: false,
      message: res.error || 'Endpoint unreachable.',
    });
  } catch {
    return NextResponse.json({ ok: false, message: 'Failed to test endpoint.' }, { status: 400 });
  }
}
