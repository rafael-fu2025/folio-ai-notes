import { describe, expect, it } from 'vitest';
import { FOLIO_CHANGELOG, FOLIO_GITHUB_URL } from '@/lib/changelog';
import { adminSectionFromPathname, pathnameForAdminSection } from '@/lib/workspaceRoutes';

describe('Public Changelog & Feedback routing', () => {
  it('contains dated, positive user-facing releases without internal security audit disclosures', () => {
    expect(FOLIO_CHANGELOG.length).toBeGreaterThanOrEqual(5);
    expect(FOLIO_GITHUB_URL).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+$/);

    const forbidden = /\b(vulnerability|audit finding|F-\d{2}|SSRF|CSRF|XSS|CVE|exploit|bypass)\b/i;
    for (const release of FOLIO_CHANGELOG) {
      expect(release.date.trim().length).toBeGreaterThan(4);
      expect(release.title.trim().length).toBeGreaterThan(3);
      expect(release.items.length).toBeGreaterThan(0);
      expect(release.title).not.toMatch(forbidden);
      for (const item of release.items) {
        expect(['new', 'improved', 'fix']).toContain(item.tag);
        expect(item.text.trim().length).toBeGreaterThan(10);
        expect(item.text).not.toMatch(forbidden);
      }
    }
  });

  it('supports /admin/feedback URL sub-route', () => {
    expect(pathnameForAdminSection('feedback')).toBe('/admin/feedback');
    expect(adminSectionFromPathname('/admin/feedback')).toBe('feedback');
  });
});
