import { _check_arg, _finite, _gt, _is_number } from '@spinajs/util';

import type { AuthnFacts } from './principal.js';

/**
 * True when `authenticatedAt` lies within `maxAgeSeconds` before `now`, the boundary included. A time after `now` or
 * an invalid one is not fresh, nor is an impersonation: the impersonator must not act on the target's credentials (M6).
 */
export function isFresh(facts: Pick<AuthnFacts, 'authenticatedAt' | 'impersonator'>, now: Date, maxAgeSeconds: number): boolean {
  return isWithin(facts?.authenticatedAt, facts?.impersonator, now, maxAgeSeconds);
}

/**
 * `isFresh` for the last verified MFA step (`mfaAt`). False without one: `authenticatedAt` never stands in for it, so a
 * session that reached aal2 by another way (an external provider) or was stored before `mfaAt` existed is not fresh.
 */
export function isMfaFresh(facts: Pick<AuthnFacts, 'mfaAt' | 'impersonator'>, now: Date, maxAgeSeconds: number): boolean {
  return isWithin(facts?.mfaAt, facts?.impersonator, now, maxAgeSeconds);
}

function isWithin(at: Date | undefined, impersonator: AuthnFacts['impersonator'], now: Date, maxAgeSeconds: number): boolean {
  _check_arg(_is_number(_finite(), _gt(0)))(maxAgeSeconds, 'maxAgeSeconds');
  if (impersonator !== undefined) return false;
  if (!(at instanceof Date) || !(now instanceof Date)) return false;
  const age = now.getTime() - at.getTime();
  return age >= 0 && age <= maxAgeSeconds * 1000;
}
