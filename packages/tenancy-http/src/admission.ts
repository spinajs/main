import type { IContainer } from '@spinajs/di';
import { admitTenant } from '@spinajs/tenancy';
import type { TenantProposal, TenantRecord, TenantResolver } from '@spinajs/tenancy';
import type { TenantRequestSource } from './source.js';

/** The first proposal of the chain, not admitted yet. A resolver that is not trusted is asked only for an authenticated principal. */
export function proposeTenant(resolvers: readonly TenantResolver[], source: TenantRequestSource): TenantProposal | undefined {
  const authenticated = source.principal?.authenticated === true;
  for (const resolver of resolvers) {
    if (!resolver.trusted && !authenticated) continue;
    const proposal = resolver.resolve(source);
    if (proposal !== undefined) return proposal;
  }
  return undefined;
}

/**
 * The tenant `proposeTenant` finds, admitted for the source's principal; undefined when no resolver proposes one.
 *
 * @throws TenantUnavailable when the proposed tenant is unknown, not active or closed to the principal
 */
export async function resolveTenant(resolvers: readonly TenantResolver[], source: TenantRequestSource, container?: IContainer): Promise<TenantRecord | undefined> {
  const proposal = proposeTenant(resolvers, source);
  return proposal === undefined ? undefined : admitTenant(proposal, source.principal, container);
}
