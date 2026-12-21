import { resourceKey } from '@spinajs/authz';
import type { AuthzCommand, Principal, ResourceRef } from '@spinajs/authz';
import { AdminAssignmentStore, MembershipStore, honoured, loadRoleIndex, rowsUpward, setKeysOf, subjectKeyOf } from '@spinajs/authz-rbac';
import type { AssignmentSubject } from '@spinajs/authz-rbac';

import { GROUP_TYPE, TEAM_TYPE } from '../api.js';
import { domainContainer, execute } from '../host.js';
import { Group } from '../models/Group.js';
import { Team } from '../models/Team.js';
import { PROBE, isSystem, reasonOf } from './common.js';
import { linkGroup, linkSubTeam } from './links.js';

type SetRef = { readonly role: string; readonly scope: ResourceRef };

/**
 * Links between member sets are written as SYSTEM, so the admin guard never judges them. When the members of `child`
 * (null: a new, empty set) would get a role by joining `into`, the actor must be able to add a member to `into`.
 * @throws AuthzAdminFailure `escalation`, or `forbidden` when the actor may not add members there at all
 */
export async function assertMayNest(actor: Principal, into: SetRef, child: AssignmentSubject | null, op: string): Promise<void> {
  if (isSystem(actor) || !(await givesRoles(into, child))) return;
  await execute(actor, [{ kind: 'set.addMember', set: into, member: PROBE }], reasonOf(op, actor), { dryRun: true });
}

/**
 * A set `child` is not yet in, `into` or one above it, holds a live role. The links of the team structure do not count:
 * whoever may create a sub-team or a group below a parent may join it to the parent.
 */
async function givesRoles(into: SetRef, child: AssignmentSubject | null): Promise<boolean> {
  const container = await domainContainer();
  // Without it the model ignores roles that reach a set through another set.
  if (!container.hasRegistered(MembershipStore)) return false;
  const memberships = await container.resolve<MembershipStore>(MembershipStore);
  const assignments = await container.resolve<AdminAssignmentStore>(AdminAssignmentStore);
  const roles = await loadRoleIndex(container, 'teams');
  const now = new Date();
  const read = (keys: readonly string[]) => assignments.forSubjectKeys(keys, now);

  const joined = setKeysOf(roles, into);
  const above = await rowsUpward(roles, [...joined, ...(await memberships.setsOf(joined, now)).map((m) => m.setKey)], read);
  const held = above.filter((a) => honoured(roles, a) && roles.roles.get(a.role)?.deny !== true);
  if (held.length === 0) return false;
  const already = child ? await lastingSets(child) : new Set<string>();
  const gained = held.filter((a) => !already.has(subjectKeyOf(a.subject)));
  const structure = await structuralLinks(gained.flatMap((a) => ('set' in a.subject ? [a.subject.set.scope] : [])));
  return gained.some((a) => !structure.has(linkKey(a.subject, a.role, a.scope)));

  /** The sets `child` is in for good, by its rows and by the closure the model reads. A link would outlast a membership that ends. */
  async function lastingSets(set: AssignmentSubject): Promise<ReadonlySet<string>> {
    const rows = await rowsUpward(roles, [subjectKeyOf(set)], async (keys) => (await read(keys)).filter((a) => a.expiresAt == null));
    const byRows = new Set(rows.flatMap((a) => setKeysOf(roles, a)));
    return new Set((await memberships.setsOf([subjectKeyOf(set)], now)).filter((m) => m.expiresAt === undefined && byRows.has(m.setKey)).map((m) => m.setKey));
  }
}

const linkKey = (subject: AssignmentSubject, role: string, scope: ResourceRef): string => [subjectKeyOf(subject), role, resourceKey(scope)].join('\u0000');

/** The links the rows of these teams and groups stand for. */
async function structuralLinks(scopes: readonly ResourceRef[]): Promise<ReadonlySet<string>> {
  const idsOf = (type: string) => [...new Set(scopes.flatMap((s) => (s.type === type && typeof s.id === 'string' ? [s.id] : [])))];
  const groupIds = idsOf(GROUP_TYPE);
  const teamIds = idsOf(TEAM_TYPE);
  const why = 'teams: the links between the sets above a parent';
  const groups = groupIds.length > 0 ? await Group.query().whereIn('id', groupIds).unscoped(why) : [];
  const teams = teamIds.length > 0 ? await Team.query().whereIn('id', teamIds).unscoped(why) : [];
  const links: AuthzCommand[] = [...groups.map(linkGroup), ...teams.flatMap((t) => (t.parent_id ? [linkSubTeam(t.id, t.parent_id)] : []))];
  return new Set(links.flatMap((c) => (c.kind === 'assignment.grant' ? [linkKey(c.subject, c.role, c.scope)] : [])));
}
