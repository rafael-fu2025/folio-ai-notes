import { NextResponse } from 'next/server';
import { isOAuthProviderConfigured } from '@/lib/oauth';
import { getTurnstileSiteKey, isTurnstileEnabled } from '@/lib/turnstile';

export const dynamic = 'force-dynamic';

/**
 * GET /api/auth/providers — public capability flags for the login screen
 * (never exposes secrets).
 */
export async function GET() {
  return NextResponse.json(
    {
      google: isOAuthProviderConfigured('google'),
      github: isOAuthProviderConfigured('github'),
      turnstileSiteKey: isTurnstileEnabled() ? getTurnstileSiteKey() : null,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
