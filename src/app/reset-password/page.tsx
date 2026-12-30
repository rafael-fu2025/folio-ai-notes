import type { Metadata } from 'next';
import { ResetPasswordForm } from './ResetPasswordForm';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Reset password — Folio',
  description: 'Choose a new password for your Folio account.',
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams?: Promise<{ token?: string | string[] }>;
}) {
  const resolved = searchParams ? await searchParams : undefined;
  const raw = resolved?.token;
  const token = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw[0] || '' : '';
  return <ResetPasswordForm token={token} />;
}
