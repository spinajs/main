import type { Principal, PrincipalRef } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';

import { executeAll } from './admin-batch.js';
import { tenancyAuthz } from './host.js';
import { TENANT_MEMBERS_REMOVE, TENANT_MEMBER_ROLE, tenantResource } from './names.js';

/** Membership of a tenant is `tenant.member` at `tenant:<id>`; the admin checks the actor's right to change it. */
@Injectable()
export class TenantMembership {
  public async add(actor: Principal, tenant: string, member: PrincipalRef): Promise<void> {
    const authz = await tenancyAuthz();
    await authz.admin().assign(actor, { subject: { type: member.type, id: member.id }, role: TENANT_MEMBER_ROLE, scope: tenantResource(tenant) });
  }

  /** Every assignment of `member` at the tenant itself; the teams bridge also takes it out of the tenant's teams. */
  public async remove(actor: Principal, tenant: string, member: PrincipalRef): Promise<void> {
    const authz = await tenancyAuthz();
    const scope = tenantResource(tenant);
    await authz.assert(actor, TENANT_MEMBERS_REMOVE, scope);
    await executeAll(authz, actor, [{ kind: 'assignment.revokeWhere', scope, subject: { type: member.type, id: member.id } }], 'tenancy: member removed');
  }
}
