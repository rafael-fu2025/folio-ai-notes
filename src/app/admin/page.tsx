import { AdminConsole } from '@/components/admin/AdminConsole';

export const metadata = {
  title: 'Folio Admin Console',
  description: 'Centralized AI configuration, user management, and workspace administration for Folio.',
};

export default function AdminPage() {
  return <AdminConsole />;
}
