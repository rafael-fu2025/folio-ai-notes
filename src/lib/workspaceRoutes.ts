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

function cleanPathname(pathname: string): string {
  const clean = String(pathname || '/').replace(/\/+$/, '');
  return clean || '/';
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
  if (clean.startsWith(NOTEBOOK_PREFIX)) return clean.length > NOTEBOOK_PREFIX.length;
  return SLUG_VIEWS.has(clean);
}
