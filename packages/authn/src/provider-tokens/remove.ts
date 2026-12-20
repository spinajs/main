import type { AuthnContext, IdentityRef, PrincipalRef } from '../contracts/index.js';
import type { ProviderTokenStore } from '../contracts/provider-token.js';
import type { AuthnAuditor } from '../audit/authn-audit.js';

export interface ProviderTokenRemoval {
  readonly identity: IdentityRef;
  /** Omitted: every provider. */
  readonly provider?: string;
  /** e.g. `users.ban`, `identity.unlink`, `company.removed`, `disconnect`. */
  readonly reason: string;
  readonly actor?: PrincipalRef;
}

/** The one audited way to delete stored provider tokens; used by authn-oidc, users and plan 3. */
export async function removeProviderTokens(deps: { store: ProviderTokenStore; audit: AuthnAuditor }, ctx: Pick<AuthnContext, 'now' | 'ip' | 'userAgent'>, r: ProviderTokenRemoval): Promise<number> {
  const removed = await deps.store.remove(r.identity, r.provider);
  if (removed > 0) {
    await deps.audit.publishIn(ctx, {
      type: 'provider-token.remove',
      outcome: 'success',
      identity: r.identity,
      reason: r.reason,
      ...(r.actor ? { actor: r.actor } : {}),
      data: { provider: r.provider ?? '*', removed },
    });
  }
  return removed;
}
