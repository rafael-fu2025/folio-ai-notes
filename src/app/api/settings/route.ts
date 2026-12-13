import { NextResponse } from 'next/server';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { encryptSecret } from '@/lib/crypto';
import { AiConfig } from '@/lib/types';

export async function PUT(req: Request) {
  try {
    await ensureDatabaseReady();
    const userId = await getCurrentUserId();
    const body = (await req.json()) as AiConfig;
    const provider = body.provider === 'custom' ? 'custom' : 'local';
    const baseUrl = (body.endpointUrl || '').trim();
    const model = (body.model || '').trim();
    const apiKeyPlain = (body.apiKey || '').trim();
    const apiKeyEncrypted = encryptSecret(apiKeyPlain);
    const temperature = Number.isFinite(Number(body.temperature)) ? Number(body.temperature) : 0.3;
    const tone =
      body.tone === 'executive' || body.tone === 'detailed' ? body.tone : 'concise';
    const systemPrompt = body.systemPrompt || '';

    await getPool().query(
      `INSERT INTO ai_settings (user_id, provider, base_url, model, api_key_enc, temperature, tone, system_prompt, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
       ON CONFLICT (user_id) DO UPDATE SET
         provider = EXCLUDED.provider,
         base_url = EXCLUDED.base_url,
         model = EXCLUDED.model,
         api_key_enc = EXCLUDED.api_key_enc,
         temperature = EXCLUDED.temperature,
         tone = EXCLUDED.tone,
         system_prompt = EXCLUDED.system_prompt,
         updated_at = now()`,
      [userId, provider, baseUrl, model, apiKeyEncrypted, temperature, tone, systemPrompt]
    );

    return NextResponse.json({
      provider,
      endpointUrl: baseUrl,
      model,
      apiKey: apiKeyPlain,
      temperature,
      tone,
      systemPrompt,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save AI settings';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
