import type { WorkspaceView } from './types';

/**
 * URL slug <-> workspace view mapping. Each workspace screen has a stable path
 * so reloads, deep links and back/forward navigation stay on the same view.
 * Notebooks use `/notebook/<encoded name>`.
 */
const VIEW_SLUGS: Record<Exclude<WorkspaceView, `folder:${string}`>, string> = {
  all: '/',
  daily: '/daily',
  calendar: '/calendar',
  database: '/database',
  unfiled: '/unfiled',
  pinned: '/pinned',
  tasks: '/tasks',
  transcripts: '/transcripts',
  graph: '/graph',
  whiteboard: '/whiteboard',
  study: '/study',
  'smart:recent': '/smart/recent',
  'smart:meetings': '/smart/meetings',
  'smart:tasks': '/smart/tasks',
  'smart:clips': '/smart/clips',
  'smart:private': '/smart/private',
  archive: '/archive',
  trash: '/trash',
};

const SLUG_VIEWS = new Map<string, WorkspaceView>(
  Object.entries(VIEW_SLUGS).map(([view, slug]) => [slug, view as WorkspaceView])
);

const NOTEBOOK_PREFIX = '/notebook/';

export type StudyTab = 'flashcards' | 'quiz' | 'tutor' | 'audio';

const STUDY_TAB_SLUGS: Record<StudyTab, string> = {
  flashcards: '/study/flashcards',
  quiz: '/study/quiz',
  tutor: '/study/tutor',
  audio: '/study/audio',
};

const SLUG_STUDY_TABS = new Map<string, StudyTab>(
  Object.entries(STUDY_TAB_SLUGS).map(([tab, slug]) => [slug, tab as StudyTab])
);

export type AdminSection =
  | 'overview'
  | 'ai'
  | 'monitoring'
  | 'traffic'
  | 'feedback'
  | 'transcription'
  | 'websearch'
  | 'email'
  | 'users'
  | 'audit'
  | 'system';

const ADMIN_SECTION_SLUGS: Record<AdminSection, string> = {
  overview: '/admin/overview',
  ai: '/admin/ai',
  monitoring: '/admin/monitoring',
  traffic: '/admin/traffic',
  feedback: '/admin/feedback',
  transcription: '/admin/transcription',
  websearch: '/admin/websearch',
  email: '/admin/email',
  users: '/admin/users',
  audit: '/admin/audit',
  system: '/admin/system',
};

const SLUG_ADMIN_SECTIONS = new Map<string, AdminSection>(
  Object.entries(ADMIN_SECTION_SLUGS).map(([section, slug]) => [slug, section as AdminSection])
);

function cleanPathname(pathname: string): string {
  const clean = String(pathname || '/').replace(/\/+$/, '');
  return clean || '/';
}

export function pathnameForStudyTab(tab: StudyTab): string {
  return STUDY_TAB_SLUGS[tab] || '/study/flashcards';
}

export function studyTabFromPathname(pathname: string): StudyTab {
  const clean = cleanPathname(pathname);
  return SLUG_STUDY_TABS.get(clean) || 'flashcards';
}

export function pathnameForAdminSection(section: AdminSection): string {
  return ADMIN_SECTION_SLUGS[section] || '/admin/overview';
}

export function adminSectionFromSlug(slug: string | null | undefined): AdminSection | null {
  const clean = String(slug || '').trim().toLowerCase();
  return SLUG_ADMIN_SECTIONS.get(`/admin/${clean}`) ?? null;
}

export function adminSectionFromPathname(pathname: string): AdminSection {
  const clean = cleanPathname(pathname);
  return SLUG_ADMIN_SECTIONS.get(clean) || 'overview';
}

export function pathnameForView(view: WorkspaceView): string {
  if (view.startsWith('folder:')) {
    const name = view.slice('folder:'.length) || 'Notebook';
    return `${NOTEBOOK_PREFIX}${encodeURIComponent(name)}`;
  }
  return VIEW_SLUGS[view as Exclude<WorkspaceView, `folder:${string}`>] || '/';
}

export function viewFromPathname(pathname: string): WorkspaceView {
  const clean = cleanPathname(pathname);
  if (SLUG_STUDY_TABS.has(clean)) return 'study';
  if (clean.startsWith(NOTEBOOK_PREFIX)) {
    const raw = clean.slice(NOTEBOOK_PREFIX.length);
    if (!raw) return 'all';
    try {
      const name = decodeURIComponent(raw);
      return name ? (`folder:${name}` as WorkspaceView) : 'all';
    } catch {
      return 'all';
    }
  }
  return SLUG_VIEWS.get(clean) || 'all';
}

/** True when the path is a workspace screen slug that should render the app shell. */
export function isWorkspaceViewPath(pathname: string): boolean {
  const clean = cleanPathname(pathname);
  if (clean === '/') return false;
  if (SLUG_STUDY_TABS.has(clean)) return true;
  if (clean.startsWith(NOTEBOOK_PREFIX)) return clean.length > NOTEBOOK_PREFIX.length;
  return SLUG_VIEWS.has(clean);
}
