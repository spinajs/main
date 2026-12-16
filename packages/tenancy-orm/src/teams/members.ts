import type { Principal, PrincipalRef } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';
import { runInTenant } from '@spinajs/tenancy';

import { TenantMembership } from '../authz/members.js';
import { removeTenantMember } from './removal.js';

/** With teams inside tenants, leaving a tenant also leaves its teams and groups. */
@Injectable(TenantMembership)
export class TeamsTenantMembership extends TenantMembership {
  public override async remove(actor: Principal, tenant: string, member: PrincipalRef): Promise<void> {
    await runInTenant(tenant, () => removeTenantMember(actor, member));
  }
}
