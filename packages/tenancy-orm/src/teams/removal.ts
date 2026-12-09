import { AuthzAdminFailure, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { AuthzCommand, Principal, PrincipalRef, ResourceRef } from '@spinajs/authz';
import { AssignmentStore, subjectKeyOf } from '@spinajs/authz-rbac';
import { InvalidOperation } from '@spinajs/exceptions';
import { requireTenant } from '@spinajs/tenancy';
import { GROUP_MEMBER_ROLE, GROUP_TYPE, Group, TEAM_OWNER_ROLE, TEAM_TYPE, Team } from '@spinajs/teams';

import { tenancyAuthz, tenancyAuthzContainer } from '../authz/host.js';
import { TENANT_MEMBERS_REMOVE, tenantResource } from '../authz/names.js';

export interface RemovedFromTenant {
  readonly tenant: string;
  /** The scopes whose assignments of the member were revoked, as `type:id`. */
  readonly scopes: readonly string[];
  /** The keys of the group sets the member was a direct member of (its `group.member` assignments among `scopes`). */
  readonly sets: readonly string[];
}

const keyOf = (r: ResourceRef): string => `${r.type}:${String(r.id)}`;

async function assignmentStore(): Promise<AssignmentStore> {
  const container = await tenancyAuthzContainer();
  if (!container.hasRegistered(AssignmentStore)) throw new InvalidOperation('tenancy-orm: removeTenantMember needs the RBAC AssignmentStore (authz.rbac.stores)');
  return container.resolve<AssignmentStore>(AssignmentStore);
}

/** The keys of `refs` that are teams or groups of the current tenant: Team and Group are tenant models, confined to it. */
async function inThisTenant(refs: readonly ResourceRef[]): Promise<Set<string>> {
  const ids = (type: string) => [...new Set(refs.filter((r) => r.type === type && typeof r.id === 'string').map((r) => String(r.id)))];
  const [teamIds, groupIds] = [ids(TEAM_TYPE), ids(GROUP_TYPE)];
  return runWithPrincipal(SYSTEM, async () => {
    const teams = teamIds.length > 0 ? await Team.query().whereIn('id', teamIds) : [];
    const groups = groupIds.length > 0 ? await Group.query().whereIn('id', groupIds) : [];
    return new Set([...teams.map((t) => keyOf({ type: TEAM_TYPE, id: t.id })), ...groups.map((g) => keyOf({ type: GROUP_TYPE, id: g.id }))]);
  });
}

/**
 * Takes `member` out of the current tenant: every assignment it holds at the tenant and at the tenant's teams and
 * groups, in one SYSTEM batch after `tenant:members.remove` was checked. A group membership is an assignment of
 * `group.member` at the group (`set.addMember` is sugar for it), so the revocation at the group scope takes it; a
 * `set.removeMember` after it would find no row and fail the batch.
 * The tenant part is judged by the admin guard as `actor` first (ranks, the last `tenant.owner`), and the owner of a
 * team is refused outright: transfer the ownership first.
 */
export async function removeTenantMember(actor: Principal, member: PrincipalRef): Promise<RemovedFromTenant> {
  const tenantId = requireTenant().id;
  const tenant = tenantResource(tenantId);
  const authz = await tenancyAuthz();
  await authz.assert(actor, TENANT_MEMBERS_REMOVE, tenant);

  const subject: PrincipalRef = { type: member.type, id: member.id };
  const rows = await (await assignmentStore()).forSubjects([subject], new Date());
  const local = await inThisTenant(rows.map((a) => a.scope));
  local.add(keyOf(tenant));

  const mine = rows.filter((a) => local.has(keyOf(a.scope)));
  const scopes = [...new Map(mine.map((a) => [keyOf(a.scope), a.scope])).values()];
  const sets = [...new Set(mine.filter((a) => a.scope.type === GROUP_TYPE && a.role === GROUP_MEMBER_ROLE).map((a) => subjectKeyOf({ set: { role: a.role, scope: a.scope } })))];
  const owned = mine.find((a) => a.scope.type === TEAM_TYPE && a.role === TEAM_OWNER_ROLE);
  if (owned) throw new AuthzAdminFailure('conflict', `${member.type}:${member.id} owns ${keyOf(owned.scope)}: transfer the ownership first`, 'member');

  const commands = scopes.map((scope): AuthzCommand => ({ kind: 'assignment.revokeWhere', scope, subject }));
  if (commands.length > 0) {
    // The SYSTEM batch below skips the admin guard, which judges the tenant roles here as the actor.
    if (scopes.some((s) => keyOf(s) === keyOf(tenant))) {
      for (const r of await authz.admin().execute(actor, [{ kind: 'assignment.revokeWhere', scope: tenant, subject }], { dryRun: true })) {
        if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
      }
    }
    for (const r of await authz.admin().execute(SYSTEM, commands, { reason: `tenancy:remove-member by ${actor.type}:${actor.id}` })) {
      if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
    }
  }
  return Object.freeze({ tenant: tenantId, scopes: Object.freeze(scopes.map(keyOf)), sets: Object.freeze(sets) });
}
