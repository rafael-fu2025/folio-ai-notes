import { describe, expect, it } from 'vitest';
import {
  bootstrapTokenMatches,
  canBootstrapOwnerWithoutToken,
  decideInitialOwnerRole,
  getBootstrapToken,
  hasWeakBootstrapToken,
  isRegistrationEnabled,
} from '@/lib/registrationPolicy';

const TOKEN = 'a-very-long-bootstrap-token-1234';

describe('isRegistrationEnabled', () => {
  it('respects explicit true/false regardless of environment', () => {
    expect(isRegistrationEnabled({ NODE_ENV: 'production', FOLIO_ALLOW_REGISTRATION: 'true' })).toBe(true);
    expect(isRegistrationEnabled({ NODE_ENV: 'development', FOLIO_ALLOW_REGISTRATION: 'false' })).toBe(false);
  });

  it('is opt-in in production and enabled by default outside production', () => {
    expect(isRegistrationEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(isRegistrationEnabled({ NODE_ENV: 'production', FOLIO_ALLOW_REGISTRATION: '' })).toBe(false);
    expect(isRegistrationEnabled({ NODE_ENV: 'development' })).toBe(true);
    expect(isRegistrationEnabled({})).toBe(true);
  });
});

describe('bootstrap token helpers', () => {
  it('ignores blank or short tokens', () => {
    expect(getBootstrapToken({})).toBeNull();
    expect(getBootstrapToken({ FOLIO_BOOTSTRAP_TOKEN: 'short' })).toBeNull();
    expect(getBootstrapToken({ FOLIO_BOOTSTRAP_TOKEN: TOKEN })).toBe(TOKEN);
    expect(hasWeakBootstrapToken({ FOLIO_BOOTSTRAP_TOKEN: 'short' })).toBe(true);
    expect(hasWeakBootstrapToken({ FOLIO_BOOTSTRAP_TOKEN: TOKEN })).toBe(false);
  });

  it('compares tokens in constant time and rejects non-strings', () => {
    expect(bootstrapTokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(bootstrapTokenMatches('wrong', TOKEN)).toBe(false);
    expect(bootstrapTokenMatches(undefined, TOKEN)).toBe(false);
    expect(bootstrapTokenMatches(123, TOKEN)).toBe(false);
  });
});

describe('canBootstrapOwnerWithoutToken', () => {
  it('allows bootstrap outside production or when explicitly opted into production local mode', () => {
    expect(canBootstrapOwnerWithoutToken({ NODE_ENV: 'development' })).toBe(true);
    expect(canBootstrapOwnerWithoutToken({ NODE_ENV: 'production', FOLIO_LOCAL_MODE: 'true' })).toBe(false);
    expect(
      canBootstrapOwnerWithoutToken({
        NODE_ENV: 'production',
        FOLIO_LOCAL_MODE: 'true',
        FOLIO_ALLOW_LOCAL_MODE_IN_PROD: 'true',
      })
    ).toBe(true);
    expect(canBootstrapOwnerWithoutToken({ NODE_ENV: 'production' })).toBe(false);
  });
});

describe('decideInitialOwnerRole', () => {
  it('grants owner to the first user in non-production without a token', () => {
    expect(
      decideInitialOwnerRole(
        { hasPrivilegedUser: false, isFirstRealUser: true, adminEmailMatch: false },
        { NODE_ENV: 'development' }
      )
    ).toEqual({ grantOwner: true, ownerClaimDenied: false });
  });

  it('never grants owner to an anonymous first user in production without a token', () => {
    const decision = decideInitialOwnerRole(
      { hasPrivilegedUser: false, isFirstRealUser: true, adminEmailMatch: false },
      { NODE_ENV: 'production' }
    );
    expect(decision.grantOwner).toBe(false);
    expect(decision.ownerClaimDenied).toBe(true);
  });

  it('grants owner in production when the correct bootstrap token is supplied', () => {
    expect(
      decideInitialOwnerRole(
        {
          hasPrivilegedUser: false,
          isFirstRealUser: true,
          adminEmailMatch: false,
          providedToken: TOKEN,
        },
        { NODE_ENV: 'production', FOLIO_BOOTSTRAP_TOKEN: TOKEN }
      )
    ).toEqual({ grantOwner: true, ownerClaimDenied: false });
  });

  it('rejects an incorrect token in production', () => {
    const decision = decideInitialOwnerRole(
      {
        hasPrivilegedUser: false,
        isFirstRealUser: true,
        adminEmailMatch: false,
        providedToken: 'wrong-token-value',
      },
      { NODE_ENV: 'production', FOLIO_BOOTSTRAP_TOKEN: TOKEN }
    );
    expect(decision.grantOwner).toBe(false);
    expect(decision.ownerClaimDenied).toBe(true);
  });

  it('does not grant owner from unverified FOLIO_ADMIN_EMAIL in production without bootstrap token (F-17)', () => {
    expect(
      decideInitialOwnerRole(
        { hasPrivilegedUser: false, isFirstRealUser: true, adminEmailMatch: true },
        { NODE_ENV: 'production' }
      )
    ).toEqual({ grantOwner: false, ownerClaimDenied: true });
    expect(
      decideInitialOwnerRole(
        { hasPrivilegedUser: false, isFirstRealUser: true, adminEmailMatch: true },
        { NODE_ENV: 'development' }
      )
    ).toEqual({ grantOwner: true, ownerClaimDenied: false });
  });

  it('never grants owner once a privileged user exists', () => {
    expect(
      decideInitialOwnerRole(
        { hasPrivilegedUser: true, isFirstRealUser: false, adminEmailMatch: false, providedToken: TOKEN },
        { NODE_ENV: 'development', FOLIO_BOOTSTRAP_TOKEN: TOKEN }
      )
    ).toEqual({ grantOwner: false, ownerClaimDenied: false });
  });
});
