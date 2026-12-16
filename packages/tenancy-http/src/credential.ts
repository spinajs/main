import type { Principal } from '@spinajs/principal';
import { TenantUnavailable } from '@spinajs/tenancy';

/**
 * Refuses a principal whose credential is bound to another tenant than `tenant`. A session must be bound to `tenant`
 * itself: one bound to another tenant, to all tenants or to none (issued before tenant binding or outside any tenant)
 * is refused. A per-request credential (an API token) is refused when it is bound to another tenant or to all
 * tenants; one bound to none is not checked, `canEnter` decided for it.
 *
 * @throws TenantUnavailable with the reason 'forbidden'
 */
export function assertCredentialTenant(principal: Principal | undefined, tenant: string): void {
  const facts = principal?.authn;
  if (principal === undefined || facts === undefined || facts.tenant === tenant) return;
  const session = facts.sessionHandle !== undefined;
  if (!session && facts.tenant === undefined) return;
  const who = `${principal.type}:${principal.id}`;
  if (facts.tenant === undefined) {
    throw new TenantUnavailable('forbidden', `the session of ${who} is bound to no tenant; issue or rotate it inside tenant "${tenant}"`);
  }
  const credential = session ? 'session' : `${facts.strategy} credential`;
  throw new TenantUnavailable('forbidden', `the ${credential} of ${who} is bound to another tenant than "${tenant}"`);
}
