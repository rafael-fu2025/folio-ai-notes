import { describe, expect, it } from 'vitest';
import {
  SERVICE_CATALOG,
  SERVICE_KEYS,
  isAccountDisabled,
  isServiceDisabled,
  isServiceKey,
  normalizeDisabledServices,
  sanitizeDisabledServices,
  serviceDescription,
  serviceLabel,
} from '@/lib/services';
import { isPlaceholderUser } from '@/lib/serviceGuards';

describe('service catalog', () => {
  it('lists every service key once with a label and description', () => {
    expect(SERVICE_CATALOG.map((s) => s.key)).toEqual([...SERVICE_KEYS]);
    expect(new Set(SERVICE_KEYS).size).toBe(SERVICE_KEYS.length);
    for (const spec of SERVICE_CATALOG) {
      expect(spec.label.trim().length).toBeGreaterThan(2);
      expect(spec.description.trim().length).toBeGreaterThan(5);
      expect(serviceLabel(spec.key)).toBe(spec.label);
      expect(serviceDescription(spec.key)).toBe(spec.description);
    }
    expect(serviceLabel('unknown')).toBe('unknown');
  });

  it('recognizes valid service keys', () => {
    for (const key of SERVICE_KEYS) expect(isServiceKey(key)).toBe(true);
    expect(isServiceKey('ai')).toBe(true);
    expect(isServiceKey('billing')).toBe(false);
    expect(isServiceKey('')).toBe(false);
    expect(isServiceKey(null)).toBe(false);
    expect(isServiceKey(123)).toBe(false);
  });

  it('sanitizes revoked service lists: trims, dedupes and drops unknown keys', () => {
    expect(sanitizeDisabledServices([' ai ', 'ai', 'study', 'bogus', '', null, 42])).toEqual([
      'ai',
      'study',
    ]);
    expect(sanitizeDisabledServices('ai,study, web_search ,bad')).toEqual([
      'ai',
      'study',
      'web_search',
    ]);
    expect(sanitizeDisabledServices(undefined)).toEqual([]);
    expect(sanitizeDisabledServices(null)).toEqual([]);
    expect(sanitizeDisabledServices({})).toEqual([]);
    expect(normalizeDisabledServices(['imports'])).toEqual(['imports']);
  });

  it('checks whether a user has a service revoked', () => {
    const user = { disabledServices: ['ai', 'imports'] };
    expect(isServiceDisabled(user, 'ai')).toBe(true);
    expect(isServiceDisabled(user, 'imports')).toBe(true);
    expect(isServiceDisabled(user, 'study')).toBe(false);
    expect(isServiceDisabled({ disabledServices: [] }, 'ai')).toBe(false);
    expect(isServiceDisabled({}, 'ai')).toBe(false);
    expect(isServiceDisabled(null, 'ai')).toBe(false);
    expect(isServiceDisabled(undefined, 'ai')).toBe(false);
  });

  it('detects disabled accounts and placeholder rows', () => {
    expect(isAccountDisabled({ disabledAt: 123 })).toBe(true);
    expect(isAccountDisabled({ disabledAt: 0 })).toBe(true);
    expect(isAccountDisabled({ disabledAt: null })).toBe(false);
    expect(isAccountDisabled({})).toBe(false);
    expect(isAccountDisabled(null)).toBe(false);
    expect(isPlaceholderUser({ password_hash: '!disabled' })).toBe(true);
    expect(isPlaceholderUser({ password_hash: 'salt:hash' })).toBe(false);
    expect(isPlaceholderUser({})).toBe(false);
  });
});
