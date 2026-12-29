import { redirect } from 'next/navigation';
import { AdminConsole } from '@/components/admin/AdminConsole';
import { requireAdminUser } from '@/lib/auth';
import { AuthError } from '@/lib/api';
import { adminSectionFromSlug } from '@/lib/workspaceRoutes';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Folio Admin Console',
  description: 'Centralized AI configuration, user management, and workspace administration for Folio.',
};

export default async function AdminSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  try {
    await requireAdminUser();
  } catch (err) {
    if (err instanceof AuthError && (err.status === 401 || err.status === 403)) {
      redirect('/');
    }
    throw err;
  }

  const { section: rawSlug } = await params;
  const section = adminSectionFromSlug(rawSlug);
  if (!section) {
    redirect('/admin');
  }

  return <AdminConsole initialSection={section} />;
}
