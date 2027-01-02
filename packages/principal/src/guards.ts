import type { AuthnFacts, Ceiling, Principal, PrincipalRef, ResourceRef } from './principal.js';

// isPlainObject and isStringArray of @spinajs/util, repeated because this package depends on no other
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

// In every guard below null counts as absent, as it does in `ceilingHash`.

export function isResourceRef(v: unknown): v is ResourceRef {
  return isObject(v) && typeof v.type === 'string' && (v.id == null || typeof v.id === 'string');
}

/** An empty type or id passes; `parsePrincipalKey` is the one that refuses them. */
export function isPrincipalRef(v: unknown): v is PrincipalRef {
  return isObject(v) && typeof v.type === 'string' && typeof v.id === 'string';
}

/** Every field `ceilingHash` reads has the declared type, so `ceilingHash` cannot throw on `v`. */
export function isCeiling(v: unknown): v is Ceiling {
  return (
    isObject(v) &&
    (v.roles == null || isStrings(v.roles)) &&
    (v.permissions == null || isStrings(v.permissions)) &&
    (v.resources == null || (Array.isArray(v.resources) && v.resources.every(isResourceRef))) &&
    (v.expiresAt == null || v.expiresAt instanceof Date) &&
    (v.reason == null || typeof v.reason === 'string')
  );
}

/**
 * Checks the method, the strategy, the assurance, the MFA steps and the impersonator. Not checked: the times of the sign-in
 * and of the last MFA step, the session handle, the external login and the tenant.
 */
export function isAuthnFacts(v: unknown): v is AuthnFacts {
  return isObject(v) && typeof v.method === 'string' && typeof v.strategy === 'string' && typeof v.assurance === 'string' && isStrings(v.mfa) && (v.impersonator == null || isPrincipalRef(v.impersonator));
}

function isPrincipalIn(v: unknown, outer: readonly object[]): v is Principal {
  if (!isObject(v) || !isPrincipalRef(v) || typeof v.authenticated !== 'boolean' || outer.includes(v)) return false;
  return (
    (v.onBehalfOf == null || isPrincipalIn(v.onBehalfOf, [...outer, v])) &&
    (v.delegation == null || typeof v.delegation === 'string') &&
    (v.ceiling == null || isCeiling(v.ceiling)) &&
    (v.authn == null || isAuthnFacts(v.authn)) &&
    (v.companions == null || (Array.isArray(v.companions) && v.companions.every(isPrincipalRef)))
  );
}

/**
 * The fields that say who acts and under which restriction have the declared type: `type`, `id`, `authenticated`,
 * `onBehalfOf` (a chain that never returns to itself), `delegation`, `ceiling`, `authn` and `companions`, so code that
 * reads them cannot throw or read half a principal. Not checked: `source`, `attributes` and `identity`, which each
 * principal source fills its own way.
 */
export function isPrincipal(v: unknown): v is Principal {
  return isPrincipalIn(v, []);
}
