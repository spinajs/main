import { AuthzConfigError, adminContainer, optionalAdminService } from '@spinajs/authz';
import type { AdminContext, AuthzTx } from '@spinajs/authz';
import { sortedUnique } from '@spinajs/util';

import type { Assignment, AssignmentSubject } from '../contracts.js';
import { computeClosures, maxSetDepthOf } from '../membership/closure.js';
import { subjectKeyTag } from '../model/sets/keys.js';
import type { MembershipEdge, MembershipRow } from '../membership/closure.js';
import { subjectKeyOf } from '../stores/columns.js';
import { assignmentStore, subjectTag } from './common.js';
import { honoured, roleIndex, setRolesOf } from './role-index.js';
import type { RoleIndex } from './role-index.js';
import { AdminMembershipStore } from './ports.js';
import { isLiveAt, isSetSubject } from './rows.js';

/** Above this many changed members a write tags `*`: a member's cached decisions carry only its own subject tag. */
const MEMBERSHIP_TAG_LIMIT = 1000;

/** The membership edges of assignment rows: a row the model honours, for each subjectSet role its role holds. */
export function membershipEdges(roles: RoleIndex, rows: readonly Assignment[]): MembershipEdge[] {
  const setRoles = new Map<string, readonly string[]>();
  const out: MembershipEdge[] = [];
  for (const row of rows) {
    if (!honoured(roles, row)) continue;
    if (!setRoles.has(row.role)) setRoles.set(row.role, setRolesOf(roles, row.role));
    const sets = setRoles.get(row.role)!;
    // A recompute would write an unreadable expiry back as NULL: a membership that never expires.
    if (sets.length > 0 && row.expiresAt != null && Number.isNaN(row.expiresAt.getTime())) throw new AuthzConfigError(`rbac: assignment '${row.id}' has an unreadable expiresAt; repair its expires_at before the memberships of ${subjectKeyOf(row.subject)} are recomputed`);
    for (const role of sets) out.push({ memberKey: subjectKeyOf(row.subject), setKey: subjectKeyOf({ set: { role, scope: row.scope } }), expiresAt: row.expiresAt ?? null });
  }
  return out;
}

/** The keys of the sets holding `role` at `scope` makes a subject a direct member of; none for a row the model ignores. */
export function setKeysOf(roles: RoleIndex, { role, scope }: Pick<Assignment, 'role' | 'scope'>): string[] {
  return honoured(roles, { role, scope }) ? setRolesOf(roles, role).map((name) => subjectKeyOf({ set: { role: name, scope } })) : [];
}

/**
 * The live rows held by the sets `keys` and by every set these belong to, followed through the rows themselves: the
 * closure table can lag behind rows written outside AuthzAdmin, and the next write below those sets makes them count.
 * Unlike `computeClosures` it accepts a cycle or a chain past maxSetDepth, so a guard does not stop who repairs one.
 * `read` answers the live rows of subject keys (`AdminAssignmentStore.forSubjectKeys`).
 */
export async function rowsUpward(roles: RoleIndex, keys: readonly string[], read: (keys: readonly string[]) => Promise<readonly Assignment[]>): Promise<Assignment[]> {
  const known = new Set(keys);
  const out: Assignment[] = [];
  for (let next = [...known]; next.length > 0; ) {
    const rows = await read(next);
    out.push(...rows);
    next = [...new Set(rows.flatMap((a) => setKeysOf(roles, a)))].filter((k) => !known.has(k));
    for (const k of next) known.add(k);
  }
  return out;
}

/** The subjects of the rows whose role makes them a set member: only those need a refresh. */
export async function memberSubjects(ctx: AdminContext, rows: readonly Pick<Assignment, 'subject' | 'role'>[]): Promise<AssignmentSubject[]> {
  if (rows.length === 0) return [];
  const roles = await roleIndex(ctx);
  return rows.filter((r) => setRolesOf(roles, r.role).length > 0).map((r) => r.subject);
}

const liveEntries = (rows: readonly MembershipRow[], now: Date): Map<string, string> => new Map(rows.filter((r) => isLiveAt(r.expiresAt, now)).map((r) => [`${r.setKey}\u0000${r.expiresAt?.getTime() ?? ''}`, r.setKey]));

/**
 * Recomputes, inside the batch transaction, the closure rows of `touched` and of every member below them (a
 * change above a set changes the sets of all its members). Call it after the assignment rows changed. Returns
 * the tags of the change: `subject:<setKey>` for every set that gained, lost or re-expired a member,
 * `subject:<memberKey>` for the touched members and for every member whose live sets changed (`*` in their
 * place past MEMBERSHIP_TAG_LIMIT), never `role:` (ChangeAudience narrows pushes by these keys). A domain
 * without an AdminMembershipStore keeps no closure and returns none.
 * @throws AuthzAdminFailure `set_cycle` or `set_too_deep` before any closure row is written
 */
export async function refreshMemberships(ctx: AdminContext, tx: AuthzTx, touched: readonly AssignmentSubject[]): Promise<string[]> {
  if (touched.length === 0) return [];
  const memberships = await optionalAdminService(ctx, AdminMembershipStore);
  if (!memberships) return [];
  const roles = await roleIndex(ctx);
  const assignments = await assignmentStore(ctx);
  const keys = [...new Set(touched.map(subjectKeyOf))];
  const affected = sortedUnique([...keys, ...(await memberships.allMembersOf(keys))]);
  const before = await memberships.rowsOf(affected);
  const after = await computeClosures(affected, async (k) => membershipEdges(roles, await assignments.forSubjectKeys(k, ctx.now)), await maxSetDepthOf(adminContainer(ctx)));
  for (const k of affected) await memberships.replace(k, after.get(k) ?? [], tx);

  const changed: string[] = [];
  const sets = new Set<string>();
  for (const k of affected) {
    const was = liveEntries(
      before.filter((r) => r.memberKey === k),
      ctx.now,
    );
    const is = liveEntries(after.get(k) ?? [], ctx.now);
    const moved = [...[...was].filter(([e]) => !is.has(e)), ...[...is].filter(([e]) => !was.has(e))];
    if (moved.length === 0) continue;
    changed.push(k);
    for (const [, setKey] of moved) sets.add(setKey);
  }
  if (changed.length === 0) return [];
  // A set key tag matches no cached decision; AssignmentCache drops every set entry on any subject: tag.
  const tags = [...sets, ...keys].map(subjectKeyTag);
  if (changed.length <= MEMBERSHIP_TAG_LIMIT) tags.push(...changed.map(subjectKeyTag));
  else tags.push('*');
  return [...new Set(tags)];
}

/**
 * Tags of an assignment's subject: a principal's own. For a set, with a closure table: `subject:<setKey>`, the
 * set's node as a principal (a `group` principal speaks for its set and is in no closure row) and its live
 * members (`*` in their place past MEMBERSHIP_TAG_LIMIT). Without a closure table the set role, as before: no
 * member list exists to narrow it.
 */
export async function subjectTags(ctx: AdminContext, s: AssignmentSubject): Promise<string[]> {
  if (!isSetSubject(s)) return [subjectTag(s)];
  const memberships = await optionalAdminService(ctx, AdminMembershipStore);
  if (!memberships) return [subjectTag(s)];
  const setKey = subjectKeyOf(s);
  const members = await memberships.membersOf(setKey, ctx.now);
  const scope = s.set.scope;
  const own = [`subject:${setKey}`, ...(scope.id === undefined ? [] : [subjectTag({ type: scope.type, id: scope.id })])];
  return members.length > MEMBERSHIP_TAG_LIMIT ? [...own, '*'] : [...own, ...members.map(subjectKeyTag)];
}
