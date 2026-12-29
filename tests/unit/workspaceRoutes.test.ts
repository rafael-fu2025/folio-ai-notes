import { describe, expect, it } from 'vitest';
import {
  adminSectionFromPathname,
  adminSectionFromSlug,
  isWorkspaceViewPath,
  pathnameForAdminSection,
  pathnameForStudyTab,
  pathnameForView,
  studyTabFromPathname,
  viewFromPathname,
  type AdminSection,
  type StudyTab,
} from '@/lib/workspaceRoutes';
import type { WorkspaceView } from '@/lib/types';

describe('workspace view routes', () => {
  it('maps every primary view to a stable slug and back', () => {
    const views: WorkspaceView[] = [
      'all',
      'daily',
      'calendar',
      'database',
      'unfiled',
      'pinned',
      'tasks',
      'transcripts',
      'graph',
      'whiteboard',
      'study',
      'smart:recent',
      'smart:meetings',
      'smart:tasks',
      'smart:clips',
      'smart:private',
      'archive',
      'trash',
    ];
    for (const view of views) {
      const path = pathnameForView(view);
      expect(viewFromPathname(path)).toBe(view);
      if (view !== 'all') expect(isWorkspaceViewPath(path)).toBe(true);
    }
    expect(pathnameForView('all')).toBe('/');
    expect(pathnameForView('study')).toBe('/study');
    expect(pathnameForView('calendar')).toBe('/calendar');
    expect(viewFromPathname('/study/')).toBe('study');
  });

  it('round-trips notebook names including spaces and unicode', () => {
    for (const name of ['Thesis 2026', 'Café notes', 'A/B test', '100% done']) {
      const view = `folder:${name}` as WorkspaceView;
      const path = pathnameForView(view);
      expect(path.startsWith('/notebook/')).toBe(true);
      expect(viewFromPathname(path)).toBe(view);
      expect(isWorkspaceViewPath(path)).toBe(true);
    }
    expect(viewFromPathname('/notebook/')).toBe('all');
  });

  it('falls back to all notes for unknown paths and ignores non-view paths', () => {
    expect(viewFromPathname('/unknown')).toBe('all');
    expect(viewFromPathname('/')).toBe('all');
    expect(viewFromPathname('')).toBe('all');
    expect(isWorkspaceViewPath('/')).toBe(false);
    expect(isWorkspaceViewPath('/api/notes')).toBe(false);
    expect(isWorkspaceViewPath('/admin')).toBe(false);
    expect(isWorkspaceViewPath('/share/abc')).toBe(false);
    expect(isWorkspaceViewPath('/reset-password')).toBe(false);
    expect(isWorkspaceViewPath('/notebook/')).toBe(false);
  });

  it('round-trips Study sub-routes and resolves them to the study view', () => {
    const tabs: StudyTab[] = ['flashcards', 'quiz', 'tutor', 'audio'];
    for (const tab of tabs) {
      const path = pathnameForStudyTab(tab);
      expect(studyTabFromPathname(path)).toBe(tab);
      expect(viewFromPathname(path)).toBe('study');
      expect(isWorkspaceViewPath(path)).toBe(true);
    }
    expect(studyTabFromPathname('/study')).toBe('flashcards');
    expect(studyTabFromPathname('/study/audio/')).toBe('audio');
    expect(studyTabFromPathname('/study/unknown')).toBe('flashcards');
  });

  it('round-trips Admin section sub-routes', () => {
    const sections: AdminSection[] = [
      'overview',
      'ai',
      'monitoring',
      'transcription',
      'websearch',
      'email',
      'users',
      'audit',
      'system',
    ];
    for (const section of sections) {
      const path = pathnameForAdminSection(section);
      expect(adminSectionFromPathname(path)).toBe(section);
      expect(adminSectionFromSlug(section)).toBe(section);
      expect(isWorkspaceViewPath(path)).toBe(false);
    }
    expect(adminSectionFromPathname('/admin')).toBe('overview');
    expect(adminSectionFromPathname('/admin/monitoring/')).toBe('monitoring');
    expect(adminSectionFromSlug('unknown')).toBeNull();
  });
});
