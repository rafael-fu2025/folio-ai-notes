import crypto from 'node:crypto';

/**
 * Registration and owner-bootstrap policy.
 *
 * Defaults are secure-by-design:
 * - Public self-registration is opt-in in production: it is enabled only when
 *   `FOLIO_ALLOW_REGISTRATION=true` is set explicitly. Outside production the
 *   historical behavior (enabled unless explicitly disabled) is preserved for
 *   local development.
 * - The first registered account only becomes the workspace owner when:
 *     * the deployment is non-production (or local mode), or
 *     * the request presents the configured `FOLIO_BOOTSTRAP_TOKEN`, or
 *     * the email matches `FOLIO_ADMIN_EMAIL`.
 *   On a publicly reachable production deployment, the first anonymous
 *   registrant is a regular member — no silent admin takeover.
 */

export interface RegistrationEnv {
  NODE_ENV?: string;
  FOLIO_LOCAL_MODE?: string;
  FOLIO_ALLOW_REGISTRATION?: string;
  FOLIO_BOOTSTRAP_TOKEN?: string;
}

/** Minimum length for a usable bootstrap token (prevents trivially guessable values). */
export const MIN_BOOTSTRAP_TOKEN_LENGTH = 16;

function normalizeFlag(raw: string | undefined | null): boolean | null {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return null;
  if (['true', '1', 'yes', 'on'].includes(value)) return true;
  if (['false', '0', 'no', 'off'].includes(value)) return false;
  return null;
}

function isProduction(env: RegistrationEnv): boolean {
  return (env.NODE_ENV || '').trim().toLowerCase() === 'production';
}

/**
 * Whether public self-registration is enabled.
 * - explicit true/false wins
 * - unset/blank: enabled outside production, disabled in production
 */
export function isRegistrationEnabled(env: RegistrationEnv = process.env): boolean {
  const explicit = normalizeFlag(env.FOLIO_ALLOW_REGISTRATION);
  if (explicit !== null) return explicit;
  return !isProduction(env);
}

/**
 * Return the configured bootstrap token when it is long enough to be useful,
 * otherwise null. Weak/blank values are ignored rather than accepted.
 */
export function getBootstrapToken(env: RegistrationEnv = process.env): string | null {
  const token = String(env.FOLIO_BOOTSTRAP_TOKEN ?? '').trim();
  if (token.length < MIN_BOOTSTRAP_TOKEN_LENGTH) return null;
  return token;
}

/** Whether a configured bootstrap token is present but rejected for being too weak. */
export function hasWeakBootstrapToken(env: RegistrationEnv = process.env): boolean {
  const token = String(env.FOLIO_BOOTSTRAP_TOKEN ?? '').trim();
  return token.length > 0 && token.length < MIN_BOOTSTRAP_TOKEN_LENGTH;
}

/** Constant-time token comparison (compares SHA-256 digests to hide length). */
export function bootstrapTokenMatches(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string') return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Whether a first registrant may become the workspace owner without presenting
 * the bootstrap token. Only non-production/local deployments qualify.
 */
export function canBootstrapOwnerWithoutToken(env: RegistrationEnv = process.env): boolean {
  if (String(env.FOLIO_LOCAL_MODE ?? '').trim().toLowerCase() === 'true') return true;
  return !isProduction(env);
}

export interface OwnerClaimDecision {
  grantOwner: boolean;
  /** True when this registration could have claimed owner but no valid token was presented. */
  ownerClaimDenied: boolean;
}

/**
 * Decide whether a newly registered account should receive the owner role.
 *
 * @param input.hasPrivilegedUser  whether a real owner/admin already exists
 * @param input.isFirstRealUser    whether this is the first non-placeholder account
 * @param input.adminEmailMatch    whether the email matches FOLIO_ADMIN_EMAIL
 * @param input.providedToken      bootstrap token supplied with the request
 */
export function decideInitialOwnerRole(
  input: {
    hasPrivilegedUser: boolean;
    isFirstRealUser: boolean;
    adminEmailMatch: boolean;
    providedToken?: string | null;
  },
  env: RegistrationEnv = process.env
): OwnerClaimDecision {
  if (input.adminEmailMatch) return { grantOwner: true, ownerClaimDenied: false };
  if (input.hasPrivilegedUser) return { grantOwner: false, ownerClaimDenied: false };

  const configuredToken = getBootstrapToken(env);
  if (configuredToken) {
    if (bootstrapTokenMatches(input.providedToken, configuredToken)) {
      return { grantOwner: true, ownerClaimDenied: false };
    }
    // A token is configured: only a token holder may claim the owner role.
    return { grantOwner: false, ownerClaimDenied: true };
  }

  if (canBootstrapOwnerWithoutToken(env)) {
    return { grantOwner: input.isFirstRealUser, ownerClaimDenied: false };
  }

  // Production with registration enabled but no bootstrap token: never auto-owner.
  return { grantOwner: false, ownerClaimDenied: true };
}
