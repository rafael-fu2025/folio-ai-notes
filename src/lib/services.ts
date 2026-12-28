/**
 * Per-user feature (service) access catalog.
 *
 * Every account has access to all services by default. Admins can revoke an
 * individual service for a user (e.g. after abuse) without disabling the whole
 * account; revoked services are stored as keys in `users.disabled_services`.
 */

export const SERVICE_KEYS = [
  'ai',
  'web_search',
  'study',
  'transcription',
  'sharing',
  'imports',
] as const;

export type ServiceKey = (typeof SERVICE_KEYS)[number];

export interface ServiceSpec {
  key: ServiceKey;
  label: string;
  description: string;
}

export const SERVICE_CATALOG: readonly ServiceSpec[] = [
  {
    key: 'ai',
    label: 'AI assistant',
    description: 'Chat, note enhance/summarize/transform, briefs, proposals, recipes and live AI notes.',
  },
  {
    key: 'web_search',
    label: 'Web search',
    description: 'web_search and fetch_web_page tools inside the AI assistant.',
  },
  {
    key: 'study',
    label: 'Study Mode',
    description: 'Flashcards, quizzes, study tutor and audio overviews.',
  },
  {
    key: 'transcription',
    label: 'Transcription',
    description: 'Gemini Live note transcription, chat voice dictation and audio transcript upload.',
  },
  {
    key: 'sharing',
    label: 'Sharing',
    description: 'Public share links and emailing share links.',
  },
  {
    key: 'imports',
    label: 'Imports & clips',
    description: 'Web page clipping, file import, and photo/video import.',
  },
] as const;

const SERVICE_KEY_SET = new Set<string>(SERVICE_KEYS);

export function isServiceKey(value: unknown): value is ServiceKey {
  return typeof value === 'string' && SERVICE_KEY_SET.has(value);
}

/** Normalize a stored/requested revoke list: trim, dedupe, drop unknown keys. */
export function sanitizeDisabledServices(input: unknown): ServiceKey[] {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
    ? input.split(',')
    : [];
  const out: ServiceKey[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const key = typeof item === 'string' ? item.trim() : '';
    if (!isServiceKey(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export function normalizeDisabledServices(input: unknown): ServiceKey[] {
  return sanitizeDisabledServices(input);
}

export function serviceLabel(key: string): string {
  return SERVICE_CATALOG.find((s) => s.key === key)?.label || key;
}

export function serviceDescription(key: string): string {
  return SERVICE_CATALOG.find((s) => s.key === key)?.description || '';
}

/** Whether a user (or its disabledServices list) has the given service revoked. */
export function isServiceDisabled(
  user: { disabledServices?: readonly string[] | null } | null | undefined,
  key: ServiceKey
): boolean {
  const list = user?.disabledServices;
  return Array.isArray(list) && list.includes(key);
}

/** Whether the account is blocked from signing in (placeholder/system accounts are not). */
export function isAccountDisabled(user: { disabledAt?: number | null } | null | undefined): boolean {
  return user?.disabledAt != null;
}
