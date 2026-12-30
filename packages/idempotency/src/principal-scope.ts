import { principalAuthority, principalKey, principalRestrictions } from '@spinajs/principal';
import type { Principal } from '@spinajs/principal';

/**
 * A principal that speaks with less than the full authority of its `type:id`, or with someone else's: a ceiling
 * (scoped token, signing key, role switch, share link), a delegation, an impersonation, a link bearer or companions.
 */
export function isRestrictedPrincipal(principal: Principal): boolean {
  return principal.type === 'link' || principalRestrictions(principal).length > 0;
}

/** A scope every holder of one credential shares: no principal, an unauthenticated one, or a share link without a signed-in companion. */
export function isSharedScope(principal: Principal | undefined): boolean {
  return !principal?.authenticated || (principal.type === 'link' && !principal.companions?.length);
}

/**
 * The `principal` of an idempotency scope. An unrestricted principal keeps `principalKey` (the scope of earlier
 * records); a restricted one gets its authority too, so a reply stored for one credential of an identity never
 * replays to a narrower or borrowed credential of the same identity, nor the other way round.
 */
export function idempotencyPrincipal(principal: Principal): string {
  // a JSON array: no unrestricted key starts with '[', since principal types are framework and app names
  return isRestrictedPrincipal(principal) ? JSON.stringify(principalAuthority(principal, idempotencyPrincipal)) : principalKey(principal);
}
