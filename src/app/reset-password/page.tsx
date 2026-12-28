import type { Metadata } from 'next';
import { ResetPasswordForm } from './ResetPasswordForm';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Reset password — Folio',
  description: 'Choose a new password for your Folio account.',
};

export default function ResetPasswordPage({
  searchParams,
}: {
  searchParams?: { token?: string | string[] };
}) {
  const raw = searchParams?.token;
  const token = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw[0] || '' : '';
  return <ResetPasswordForm token={token} />;
}
