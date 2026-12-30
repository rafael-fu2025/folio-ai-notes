export const EMAIL_CATEGORIES = [
  'test',
  'password_reset',
  'admin_password_reset',
  'welcome',
  'note_share',
  'usage_warning',
  'other',
] as const;

export type EmailCategory = (typeof EMAIL_CATEGORIES)[number];

export const EMAIL_DELIVERY_STATUSES = ['sent', 'failed', 'skipped'] as const;

export type EmailDeliveryStatus = (typeof EMAIL_DELIVERY_STATUSES)[number];

export const EMAIL_CATEGORY_LABELS: Record<EmailCategory, string> = {
  test: 'Test Email',
  password_reset: 'Password Reset',
  admin_password_reset: 'Admin Reset',
  welcome: 'Welcome',
  note_share: 'Note Share',
  usage_warning: 'Usage Warning',
  other: 'Other',
};

export function normalizeEmailCategory(raw: string | null | undefined): EmailCategory {
  const v = String(raw || '').trim().toLowerCase();
  if ((EMAIL_CATEGORIES as readonly string[]).includes(v)) {
    return v as EmailCategory;
  }
  return 'other';
}
