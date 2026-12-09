import { SYSTEM } from '@spinajs/authz';
import type { AuthzCommand, PrincipalRef, ResourceRef } from '@spinajs/authz';
import { AssignmentStore } from '@spinajs/authz-rbac';
import { Injectable } from '@spinajs/di';
import { requireTenant } from '@spinajs/tenancy';
import { TEAM_TYPE, TeamMembershipHook } from '@spinajs/teams';
import type { TeamAdmission } from '@spinajs/teams';

import { tenancyAuthz, tenancyAuthzContainer } from '../authz/host.js';
import { TENANT_ADMIN_ROLE, TENANT_MEMBER_ROLE, TENANT_OWNER_ROLE, tenantResource } from '../authz/names.js';
import { TEAM_MEMBERS_ADMIT } from './names.js';

const TENANT_LADDER = new Set([TENANT_MEMBER_ROLE, TENANT_ADMIN_ROLE, TENANT_OWNER_ROLE]);

/** A principal, not a set of one (a group, a team, a role set). */
export const isPrincipal = (s: object): s is PrincipalRef => 'type' in s && 'id' in s;

async function directRoles(subject: PrincipalRef, scope: ResourceRef): Promise<string[]> {
  const container = await tenancyAuthzContainer();
  if (!container.hasRegistered(AssignmentStore)) return [];
  const rows = await (await container.resolve<AssignmentStore>(AssignmentStore)).forSubjects([{ type: subject.type, id: subject.id }], new Date());
  return rows.filter((a) => a.scope.type === scope.type && a.scope.id === scope.id).map((a) => a.role);
}

/** Whether `subject` holds `role` at `scope` on an assignment of its own, not through a set. */
export async function holdsDirectly(subject: PrincipalRef, role: string, scope: ResourceRef): Promise<boolean> {
  return (await directRoles(subject, scope)).includes(role);
}

/** Whether `subject` holds a role of the tenant ladder at `tenant` on an assignment of its own. */
export async function holdsTenantRole(subject: PrincipalRef, tenant: ResourceRef): Promise<boolean> {
  return (await directRoles(subject, tenant)).some((role) => TENANT_LADDER.has(role));
}

/** A field of a value not validated yet, or undefined when it is no object. */
export const fieldOf = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);

/** The principal `command` grants a role of the tenant ladder at `tenant`; read defensively, before AuthzAdmin validates it. */
export function tenantGrantee(command: AuthzCommand, tenant: ResourceRef): PrincipalRef | undefined {
  if (command.kind !== 'assignment.grant') return undefined;
  const scope = fieldOf(command, 'scope');
  const role = fieldOf(command, 'role');
  if (fieldOf(scope, 'type') !== tenant.type || fieldOf(scope, 'id') !== tenant.id || typeof role !== 'string' || !TENANT_LADDER.has(role)) return undefined;
  return principalOf(fieldOf(command, 'subject'));
}

/** `value` as a principal, or undefined when it is none (a set, or not readable). */
export function principalOf(value: unknown): PrincipalRef | undefined {
  const type = fieldOf(value, 'type');
  const id = fieldOf(value, 'id');
  return typeof type === 'string' && typeof id === 'string' ? { type, id } : undefined;
}

/**
 * Joining a team of a tenant makes a principal a member of the tenant. When it holds no tenant role yet, the actor needs
 * `team:members.admit` at the team, and the grant of `tenant.member` joins the SYSTEM batch of the join.
 */
@Injectable(TeamMembershipHook)
export class TenantTeamMembershipHook extends TeamMembershipHook {
  public async admit({ actor, subject, teamId, parent }: TeamAdmission): Promise<readonly AuthzCommand[]> {
    if (!isPrincipal(subject)) return [];
    const tenant = tenantResource(requireTenant().id);
    if (await holdsTenantRole(subject, tenant)) return [];
    if (actor !== SYSTEM) await (await tenancyAuthz()).assert(actor, TEAM_MEMBERS_ADMIT, parent ?? { type: TEAM_TYPE, id: teamId });
    return [{ kind: 'assignment.grant', subject: { type: subject.type, id: subject.id }, role: TENANT_MEMBER_ROLE, scope: tenant }];
  }
}
