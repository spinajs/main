import { SYSTEM } from '@spinajs/authz';
import type { AuthzCommand, Principal, PrincipalRef, ResourceRef } from '@spinajs/authz';
import { AssignmentStore } from '@spinajs/authz-rbac';
import { Injectable } from '@spinajs/di';
import { requireTenant } from '@spinajs/tenancy';
import { TEAM_TYPE, TeamMembershipHook } from '@spinajs/teams';
import type { TeamAdmission, TeamSubject } from '@spinajs/teams';

import { tenancyAuthz, tenancyAuthzContainer } from '../authz/host.js';
import { TENANT_MEMBER_ROLE, tenantResource } from '../authz/names.js';
import { TEAM_MEMBERS_ADMIT } from './names.js';

const isPrincipal = (s: TeamSubject): s is PrincipalRef => 'type' in s && 'id' in s;
const isSystem = (p: Principal): boolean => p === SYSTEM || (p.type === SYSTEM.type && p.id === SYSTEM.id);

/** Whether `subject` holds `role` at `scope` on an assignment of its own, not through a set. */
export async function holdsDirectly(subject: PrincipalRef, role: string, scope: ResourceRef): Promise<boolean> {
  const container = await tenancyAuthzContainer();
  if (!container.hasRegistered(AssignmentStore)) return false;
  const rows = await (await container.resolve<AssignmentStore>(AssignmentStore)).forSubjects([{ type: subject.type, id: subject.id }], new Date());
  return rows.some((a) => a.role === role && a.scope.type === scope.type && a.scope.id === scope.id);
}

/**
 * Joining a team of a tenant makes a principal a member of the tenant. When it is not one yet, the actor needs
 * `team:members.admit` at the team, and the grant of `tenant.member` joins the SYSTEM batch of the join.
 */
@Injectable(TeamMembershipHook)
export class TenantTeamMembershipHook extends TeamMembershipHook {
  public async admit({ actor, subject, teamId }: TeamAdmission): Promise<readonly AuthzCommand[]> {
    if (!isPrincipal(subject)) return [];
    const tenant = tenantResource(requireTenant().id);
    if (await holdsDirectly(subject, TENANT_MEMBER_ROLE, tenant)) return [];
    if (!isSystem(actor)) await (await tenancyAuthz()).assert(actor, TEAM_MEMBERS_ADMIT, { type: TEAM_TYPE, id: teamId });
    return [{ kind: 'assignment.grant', subject: { type: subject.type, id: subject.id }, role: TENANT_MEMBER_ROLE, scope: tenant }];
  }
}
