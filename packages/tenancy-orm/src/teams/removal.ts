import { AuthzAdminFailure, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { AuthzCommand, AuthzService, Principal, PrincipalRef, ResourceRef } from '@spinajs/authz';
import { AssignmentStore, subjectKeyOf } from '@spinajs/authz-rbac';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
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

async function executeAll(authz: AuthzService, actor: Principal, commands: readonly AuthzCommand[], reason: string): Promise<void> {
  for (const r of await authz.admin().execute(actor, commands, { reason })) {
    if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
  }
}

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

/** `authz.admin.maxBatch`; 100 is AuthzAdmin's own default. */
function maxBatch(): number {
  const value = DI.get(Configuration)?.get<unknown>(['authz', 'admin', 'maxBatch']);
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 100;
}

/** Why the owner of `team` cannot be taken out, and what to do first. */
async function ownerRefusal(member: PrincipalRef, team: ResourceRef): Promise<AuthzAdminFailure> {
  const row = await runWithPrincipal(SYSTEM, () => Team.query().where('id', String(team.id)).first());
  const way = row?.deleted_at ? 'restore or purge the team first' : 'transfer the ownership first';
  return new AuthzAdminFailure('conflict', `${member.type}:${member.id} owns ${keyOf(team)}: ${way}`, 'member');
}

/**
 * Takes `member` out of the current tenant: every assignment it holds at the tenant and at the tenant's teams and
 * groups, after `tenant:members.remove` was checked. A group membership is an assignment of `group.member` at the
 * group (`set.addMember` is sugar for it), so the revocation at the group scope takes it; a `set.removeMember` after it
 * would find no row and fail the batch.
 *
 * The owner of a team is refused. The tenant roles are revoked first, as `actor`: the admin guard judges ranks and the
 * last `tenant.owner` inside AuthzAdmin's serialized transaction, which a dry run before a SYSTEM batch could not.
 * The teams and groups follow as SYSTEM, in batches of `authz.admin.maxBatch`. If one fails, the member holds no
 * tenant role of its own any more; a tenant role it reaches through a group or a team of the tenant stays until this is
 * called again, which finishes the rest. At a team only the roles read here are revoked, never `team.owner`: an
 * ownership handed to the member meanwhile stays, and the team keeps its owner. A team role given to the member during
 * the call also stays; without a tenant role it grants nothing until the member is admitted again.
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
  if (owned) throw await ownerRefusal(member, owned.scope);

  const reason = `tenancy:remove-member by ${actor.type}:${actor.id}`;
  if (scopes.some((s) => keyOf(s) === keyOf(tenant))) await executeAll(authz, actor, [{ kind: 'assignment.revokeWhere', scope: tenant, subject }], reason);
  const teamRoles = [...new Map(mine.filter((a) => a.scope.type === TEAM_TYPE).map((a) => [`${keyOf(a.scope)} ${a.role}`, a])).values()];
  const rest: AuthzCommand[] = [
    ...teamRoles.map((a): AuthzCommand => ({ kind: 'assignment.revokeWhere', scope: a.scope, subject, role: a.role })),
    ...scopes.filter((s) => s.type === GROUP_TYPE).map((scope): AuthzCommand => ({ kind: 'assignment.revokeWhere', scope, subject })),
  ];
  // Each batch is idempotent (revokeWhere), so a call after a failed one finishes the rest.
  const size = maxBatch();
  for (let at = 0; at < rest.length; at += size) await executeAll(authz, SYSTEM, rest.slice(at, at + size), reason);
  return Object.freeze({ tenant: tenantId, scopes: Object.freeze(scopes.map(keyOf)), sets: Object.freeze(sets) });
}
