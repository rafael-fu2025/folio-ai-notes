import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { AuthError, apiError } from '@/lib/api';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) {
      throw new AuthError(401);
    }
    return NextResponse.json({ user });
  } catch (err) {
    return apiError(err);
  }
}
