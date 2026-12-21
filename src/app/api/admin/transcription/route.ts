import { NextResponse } from 'next/server';
import { requireAdminUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import { transcriptionConfigSchema } from '@/lib/validation';
import {
  getTranscriptionConfig,
  maskTranscriptionConfig,
  saveTranscriptionConfig,
} from '@/lib/transcriptionConfig';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await requireAdminUser();
    const cfg = await getTranscriptionConfig();
    return NextResponse.json({ transcription: maskTranscriptionConfig(cfg) });
  } catch (err) {
    return apiError(err);
  }
}

export async function PUT(req: Request) {
  try {
    assertSameOrigin(req);
    await requireAdminUser();
    const body = await readJson(req, transcriptionConfigSchema, 100_000);
    const saved = await saveTranscriptionConfig(body);
    return NextResponse.json({
      ok: true,
      transcription: maskTranscriptionConfig(saved),
    });
  } catch (err) {
    return apiError(err);
  }
}
