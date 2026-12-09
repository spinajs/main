import type { Principal } from '@spinajs/principal';
import { TenantUnavailable } from '@spinajs/tenancy';

/**
 * Refuses a principal whose session is bound to another tenant than `tenant`, to all tenants, or to none (a session
 * issued before tenant binding or outside any tenant). A principal that did not come from a session is not checked.
 *
 * @throws TenantUnavailable with the reason 'forbidden'
 */
export function assertSessionTenant(principal: Principal | undefined, tenant: string): void {
  if (principal === undefined) return;
  const facts = principal.authn;
  if (facts?.sessionHandle === undefined || facts.tenant === tenant) return;
  const who = `${principal.type}:${principal.id}`;
  throw new TenantUnavailable(
    'forbidden',
    facts.tenant === undefined ? `the session of ${who} is bound to no tenant; issue or rotate it inside tenant "${tenant}"` : `the session of ${who} is bound to another tenant than "${tenant}"`,
  );
}
