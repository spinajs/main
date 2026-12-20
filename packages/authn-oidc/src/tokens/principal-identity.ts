import type { IdentityRef, Principal } from '@spinajs/authn/contracts';
import { ProviderTokensRefused } from './errors.js';

/** The user whose provider tokens a request may use (Decision 8: never while impersonating). */
export function principalIdentity(principal: Principal | undefined): IdentityRef {
  if (!principal || !principal.authenticated) throw new ProviderTokensRefused('anonymous');
  if (principal.authn?.impersonator || principal.onBehalfOf?.authn?.impersonator) throw new ProviderTokensRefused('impersonation');
  if (principal.type === 'user') return { type: 'user', id: principal.id };
  if (principal.type === 'agent' && principal.onBehalfOf?.type === 'user') return { type: 'user', id: principal.onBehalfOf.id };
  throw new ProviderTokensRefused(principal.type);
}
