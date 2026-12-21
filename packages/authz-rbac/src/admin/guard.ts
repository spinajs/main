import { AdminGuard, AuthzAdminFailure, AuthzConfigError, GLOBAL, adminContainer, engineLog, isPermission, optionalAdminService, principalKey, readExpiry, readId, readPrincipal, readScope, requireAdminService, resourceKey } from '@spinajs/authz';
import type { AdminContext, AuthzCommand, AuthzLog, Permission, Principal, PrincipalRef, ResourceRef } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';
import { Injectable, Singleton } from '@spinajs/di';

import type { Assignment, AssignmentSubject } from '../contracts.js';
import { MembershipStore } from '../contracts.js';
import { computeClosures, maxSetDepthOf } from '../membership/closure.js';
import { parseSetKey, principalSubjectKey } from '../model/sets/keys.js';
import { subjectKeyOf } from '../stores/columns.js';
import { AccountStatusSource } from './ports.js';
import { LINK_TYPE, assignmentStore, isLinkSubject, isPlainObject, linkStore, quote } from './common.js';
import { deniesPermission, grantClosure, grantingPermissions, grantsPermission, honoured, isDenyRoleDef, ladderAppliesAt, rankOf, roleClosure, roleIndex, setRolesOf, surelyGrantsPermission } from './role-index.js';
import { linkGrants, plannedRemovals } from './removals.js';
import type { RoleIndex } from './role-index.js';
import { RbacAdminFacts } from './facts.js';
import { membershipEdges, rowsUpward, setKeysOf } from './membership.js';
import { isLiveAt, isSetSubject } from './rows.js';

/** authz.admin.guard.keepHolders entry: every scope of `scopeType` keeps a live holder of `role`. */
export interface KeepHolder {
  readonly role: string;
  readonly scopeType: string;
}

/** The guard section as AUTHZ_CONFIGURATION_SCHEMA leaves it: every switch set (default on). */
export interface AdminGuardConfig {
  /** Set while preventSelfLockout or preventLastPrivilegedRemoval is on. */
  readonly privilegedPermission?: Permission;
  readonly protectSystemRole: boolean;
  readonly preventEscalation: boolean;
  readonly preventSelfLockout: boolean;
  readonly preventLastPrivilegedRemoval: boolean;
  readonly keepHolders: readonly KeepHolder[];
}

// The schema is the gate; this floor holds for values that never went through it (runtime Configuration.set, unvalidated configs).
export function guardSwitches(section: unknown, reader: string): AdminGuardConfig {
  const raw: Record<string, unknown> = isPlainObject(section) ? section : {};
  const cfg = {
    protectSystemRole: raw.protectSystemRole !== false,
    preventEscalation: raw.preventEscalation !== false,
    preventSelfLockout: raw.preventSelfLockout !== false,
    preventLastPrivilegedRemoval: raw.preventLastPrivilegedRemoval !== false,
  };
  const needsPermission = cfg.preventSelfLockout || cfg.preventLastPrivilegedRemoval;
  if (needsPermission && !isPermission(raw.privilegedPermission)) {
    throw new AuthzConfigError(`${reader}: authz.admin.guard.privilegedPermission must name a permission while preventSelfLockout or preventLastPrivilegedRemoval is on`);
  }
  return { ...cfg, privilegedPermission: isPermission(raw.privilegedPermission) ? raw.privilegedPermission : undefined, keepHolders: readKeepHolders(raw.keepHolders, reader) };
}

function readKeepHolders(v: unknown, reader: string): readonly KeepHolder[] {
  if (v === undefined || v === null) return Object.freeze([]);
  const entry = (e: unknown): e is KeepHolder => isPlainObject(e) && typeof e.role === 'string' && e.role !== '' && typeof e.scopeType === 'string' && e.scopeType !== '' && Object.keys(e).every((k) => k === 'role' || k === 'scopeType');
  if (!Array.isArray(v) || !v.every(entry)) throw new AuthzConfigError(`${reader}: authz.admin.guard.keepHolders must be an array of { role, scopeType }, got ${JSON.stringify(v)}`);
  return Object.freeze(v.map((e) => Object.freeze({ role: e.role, scopeType: e.scopeType })));
}

// The RBAC kinds and the core's; another model's kinds are not guarded here.
type Kind = Extract<AuthzCommand['kind'], `${'assignment' | 'set' | 'link' | 'rule' | 'scope'}.${string}`> | 'policy.put' | 'policy.delete';

// Every kind it knows, so a misspelt or missing kind fails to compile; true marks the guarded ones.
const GUARDED: Readonly<Record<Kind, boolean>> = {
  'assignment.grant': true,
  'assignment.revoke': true,
  'assignment.revokeWhere': true,
  'assignment.setTags': true,
  'assignment.addTags': true,
  'assignment.removeTags': true,
  'assignment.setExpiry': true,
  'set.addMember': true,
  'set.removeMember': true,
  'link.create': true,
  'link.update': true,
  'link.revoke': true,
  'rule.put': true,
  // Deleting a rule grants no role; its permission (authz:rules.manage) is the guard.
  'rule.delete': false,
  'policy.put': false,
  'policy.delete': false,
  'scope.setAttributes': false,
  'scope.replaceAttributes': false,
  // Guarded by its permission only.
  'scope.forget': false,
};

/** A role granted at a scope; `field` names the command field the refusal points at. */
interface Target {
  readonly role: string;
  readonly scope: ResourceRef;
  readonly field: string;
  /** Set when a set row gives the role: the role the command grants and the set it makes the subject a member of. */
  readonly via?: { readonly role: string; readonly scope: ResourceRef; readonly set: { readonly role: string; readonly scope: ResourceRef } };
}

interface Call {
  readonly actor: Principal;
  readonly ctx: AdminContext;
  readonly cfg: AdminGuardConfig;
  readonly roles: RoleIndex;
  /** setRolesOf, once per role. */
  readonly sets: (role: string) => readonly string[];
  /** The actor's effective role per ladder and scope, asked once per command. */
  readonly ranks: Map<string, Promise<string | undefined>>;
  /** DefaultAdminGuard.setRows per role and scope. */
  readonly setRows: Map<string, Promise<readonly SetRow[]>>;
  /** authz.rbac.maxSetDepth, for recomputing set memberships without a command's rows. */
  readonly maxSetDepth: number;
}

/** What lies on a path to privilegedPermission, asked once per guard call. */
interface Paths {
  /** privilegedPermission and every permission that implies it. */
  readonly permissions: readonly Permission[];
  /** The role grants one of `permissions` at its own scope, conditions aside. */
  readonly privileged: (role: string) => boolean;
}

type SetRow = Assignment & { readonly subject: Extract<AssignmentSubject, { set: unknown }> };
type SetOf = Extract<AssignmentSubject, { set: unknown }>;

/** A deny of privilegedPermission a command gives `subject` at `scope`; the guard counts it as a revoke. */
interface Denial {
  readonly subject: AssignmentSubject;
  readonly scope: ResourceRef;
  /** null: it never ends. */
  readonly expiresAt: Date | null;
}

const refuse = (code: string, message: string, field?: string): AuthzAdminFailure => new AuthzAdminFailure(code, message, field);
const sameSubject = (s: AssignmentSubject, p: PrincipalRef): boolean => !isSetSubject(s) && (principalKey(s) === principalKey(p) || (s.id === '*' && s.type === p.type));
/** `role` gives `wanted`: itself, through extends, or as a higher role of its ladder. */
const givesRole = (roles: RoleIndex, role: string, wanted: string): boolean => roleClosure(roles, role, 'none').defs.some((d) => d.name === wanted);
/** A principal subject that is an account: not a share link, not a wildcard. */
const isAccount = (s: AssignmentSubject): boolean => !isSetSubject(s) && !isLinkSubject(s) && s.id !== '*';
const isAccountKey = (key: string): boolean => parseSetKey(key) === undefined && !key.startsWith(`${LINK_TYPE}:`) && !key.endsWith(':*');

/**
 * The AdminGuard of authz.admin.guard.service. Runs inside the batch
 * transaction, so it reads the batch's own earlier writes. Never injects AuthzService: it checks through
 * ctx.authz and RbacAdminFacts, reads the permission registry through ctx.authz's models or the container
 * (grantingPermissions), and reads authz.admin.guard on every call from the Configuration of the admin call's
 * container (adminContainer), as the rest of the call does.
 */
@Singleton()
@Injectable(AdminGuard)
export class DefaultAdminGuard extends AdminGuard {
  protected log: Pick<AuthzLog, 'warn'> = engineLog('authz-rbac');
  private warnedNoAccountStatus = false;

  async check(actor: Principal, c: AuthzCommand, ctx: AdminContext): Promise<void> {
    const kind: unknown = isPlainObject(c) ? c.kind : undefined;
    // Unknown kinds reach no handler (not_found); the handler owns validation.
    if (typeof kind !== 'string' || !Object.hasOwn(GUARDED, kind) || !GUARDED[kind as Kind]) return;
    const configuration = (await adminContainer(ctx).resolve(Configuration)) as Configuration;
    const cfg = guardSwitches(configuration.get(['authz', 'admin', 'guard']), `Authz domain ${quote(ctx.domain)}`);
    const roles = await roleIndex(ctx);
    const setMemo = new Map<string, readonly string[]>();
    const sets = (role: string): readonly string[] => {
      if (!setMemo.has(role)) setMemo.set(role, setRolesOf(roles, role));
      return setMemo.get(role)!;
    };
    const call: Call = { actor, ctx, cfg, roles, sets, ranks: new Map(), setRows: new Map(), maxSetDepth: await maxSetDepthOf(adminContainer(ctx)) };
    if (cfg.preventEscalation) await this.escalation(call, c);
    await this.removals(call, c);
  }

  // ---- escalation ----

  private async escalation(call: Call, c: AuthzCommand): Promise<void> {
    const facts = await this.facts(call.ctx);
    if (c.kind === 'rule.put') {
      await this.ruleRoles(call, facts, c.rule as unknown as Record<string, unknown>);
      return;
    }
    for (const t of await this.granted(call, c)) {
      // A deny role only takes permissions away.
      if (isDenyRoleDef(call.roles, t.role)) continue;
      const actor = principalKey(call.actor);
      const { via } = t;
      const what = via ? `${actor} may not grant ${quote(via.role)} at ${quote(via.scope)}: it makes the subject a member of ${quote(via.set.role)} at ${quote(via.set.scope)}, which holds ${quote(t.role)} at ${quote(t.scope)};` : `${actor} may not grant ${quote(t.role)} at ${quote(t.scope)}:`;
      const theRole = via ? quote(t.role) : 'the role';
      const [who, whose] = via ? ['the actor', "the actor's"] : ['it', 'its'];
      if (!(await facts.covers(call.actor, t.role, t.scope, call.ctx))) throw refuse('escalation', `${what} ${who} does not hold every permission of ${theRole} there`, t.field);
      // Every ladder role the grant gives, through extends and implies too, must rank at or below the actor's own.
      const holds = (ladder: string, name: string) => this.ranksAtLeast(call, facts, ladder, name, t.scope);
      for (const { name } of (await grantClosure(call.roles, t.role, holds)).defs) {
        const ladder = call.roles.ladderOf(name);
        if (ladder === undefined || (await holds(ladder, name))) continue;
        const which = name === t.role ? theRole : `${via ? theRole : 'it'} gives ${quote(name)}, which`;
        throw refuse('escalation', `${what} ${which} ranks above ${whose} own on ladder ${quote(ladder)}`, t.field);
      }
    }
  }

  /** The roles a command gives someone, each at its scope. */
  private async granted(call: Call, c: AuthzCommand): Promise<Target[]> {
    const { ctx } = call;
    switch (c.kind) {
      case 'assignment.grant': {
        const scope = readScope(c.scope, 'scope');
        const role = readId(c.role, 'role');
        return [{ role, scope, field: 'role' }, ...((await this.joinsSets(call, c.subject)) ? await this.reach(call, role, scope, 'role') : [])];
      }
      case 'set.addMember': {
        const set = c.set as { role?: unknown; scope?: unknown };
        const role = readId(set.role, 'set.role');
        const scope = readScope(set.scope, 'set.scope');
        return [{ role, scope, field: 'set.role' }, ...(await this.reach(call, role, scope, 'set.role'))];
      }
      case 'link.create': {
        const role = readId(c.role, 'role');
        const scope = readScope(c.scope, 'scope');
        return [{ role, scope, field: 'role' }, ...(await this.reach(call, role, scope, 'role'))];
      }
      case 'link.update': {
        const link = await (await linkStore(ctx)).byId(readId(c.id));
        if (!link) return [];
        // A new role replaces the link's grant, so it covers whatever else the command changes.
        if (c.role !== undefined) {
          const role = readId(c.role, 'role');
          return [{ role, scope: link.scope, field: 'role' }, ...(await this.reach(call, role, link.scope, 'role'))];
        }
        const current = (await linkGrants(link.id, ctx, true)) ?? [];
        const out: Target[] = [];
        if (extendsExpiry(link.expiresAt, c.expiresAt)) for (const a of current) out.push({ role: a.role, scope: a.scope, field: 'expiresAt' }, ...(await this.reach(call, a.role, a.scope, 'expiresAt')));
        if (c.tags !== undefined) out.push(...current.filter((a) => adds(a, c.tags)).map((a) => ({ role: a.role, scope: a.scope, field: 'tags' })));
        return out;
      }
      case 'assignment.setExpiry': {
        const row = await (await assignmentStore(ctx)).byId(readId(c.id));
        if (!row || !extendsExpiry(row.expiresAt, c.expiresAt)) return [];
        return [{ role: row.role, scope: row.scope, field: 'expiresAt' }, ...((await this.joinsSets(call, row.subject)) ? await this.reach(call, row.role, row.scope, 'expiresAt') : [])];
      }
      case 'assignment.setTags':
      case 'assignment.addTags': {
        const row = await (await assignmentStore(ctx)).byId(readId(c.id));
        return row && adds(row, c.tags) ? [{ role: row.role, scope: row.scope, field: 'tags' }] : [];
      }
      default:
        return [];
    }
  }

  private async reach(call: Call, role: string, scope: ResourceRef, field: string): Promise<Target[]> {
    const rows = await this.setRows(call, role, scope);
    return rows.map((a) => ({ role: a.role, scope: a.scope, field, via: { role, scope, set: a.subject.set } }));
  }

  /** The live rows a subject gets by holding `role` at `scope`: those of the sets it joins there, and of every set these belong to. */
  private setRows(call: Call, role: string, scope: ResourceRef): Promise<readonly SetRow[]> {
    const key = `${role}\u0000${resourceKey(scope)}`;
    if (!call.setRows.has(key)) call.setRows.set(key, this.heldFrom(call, this.setsJoined(call, role, scope)));
    return call.setRows.get(key)!;
  }

  /** The keys of the sets `role` at `scope` makes its holder a direct member of. */
  private setsJoined(call: Call, role: string, scope: ResourceRef): string[] {
    return call.sets(role).map((name) => subjectKeyOf({ set: { role: name, scope } }));
  }

  /** The live rows these sets and every set above them hold, by the closure table or by the rows; without a MembershipStore sets are one level deep. */
  private async heldFrom(call: Call, sets: readonly string[]): Promise<readonly SetRow[]> {
    if (sets.length === 0) return [];
    const { ctx, roles } = call;
    const store = await assignmentStore(ctx);
    const read = (keys: readonly string[]) => store.forSubjectKeys(keys, ctx.now);
    const memberships = await optionalAdminService(ctx, MembershipStore);
    const rows = memberships ? await rowsUpward(roles, [...sets, ...(await memberships.setsOf(sets, ctx.now)).map((m) => m.setKey)], read) : await read(sets);
    return rows.filter((a): a is SetRow => isSetSubject(a.subject));
  }

  /** A row makes its subject a set member: any principal, and a set where a MembershipStore nests sets (elsewhere the model ignores it). */
  private async joinsSets(call: Call, subject: AssignmentSubject): Promise<boolean> {
    return !isSetSubject(subject) || (await optionalAdminService(call.ctx, MembershipStore)) !== undefined;
  }

  /** The live principal rows at the set's scope (of `subject` only, if given) that make their subject a member of it, as the model counts them. */
  private async setMembers(call: Call, set: { readonly role: string; readonly scope: ResourceRef }, subject?: PrincipalRef): Promise<Assignment[]> {
    const store = await assignmentStore(call.ctx);
    const out: Assignment[] = [];
    for (const role of call.roles.roles.keys()) {
      if (!call.sets(role).includes(set.role)) continue;
      const { items } = await store.find({ scope: set.scope, role, ...(subject ? { subject: { type: subject.type, id: subject.id } } : {}), at: call.ctx.now });
      out.push(...items.filter((a) => !isSetSubject(a.subject) && honoured(call.roles, a)));
    }
    return out;
  }

  /** The keys of the sets the model counts `who` in: by a row of its own or of its wildcard and, with a MembershipStore, through other sets. */
  private async setsOf(call: Call, who: PrincipalRef): Promise<ReadonlySet<string>> {
    const { ctx, roles } = call;
    const keys = [principalSubjectKey(who), subjectKeyOf({ type: who.type, id: '*' })];
    const direct = (await (await assignmentStore(ctx)).forSubjectKeys(keys, ctx.now)).flatMap((a) => setKeysOf(roles, a));
    const nested = (await (await optionalAdminService(ctx, MembershipStore))?.setsOf(keys, ctx.now)) ?? [];
    return new Set([...direct, ...nested.map((m) => m.setKey)]);
  }

  /** A role a rule names (minRole, a string maxRole) must not rank above the actor's own at the rule scope. */
  private async ruleRoles(call: Call, facts: RbacAdminFacts, rule: Record<string, unknown>): Promise<void> {
    const scope = readScope(rule.scope, 'rule.scope');
    const ladderOfRule = typeof rule.ladder === 'string' ? rule.ladder : undefined;
    for (const key of ['minRole', 'maxRole'] as const) {
      const role = rule[key];
      if (typeof role !== 'string') continue;
      const ladder = ladderOfRule ?? call.roles.ladderOf(role);
      const what = `${principalKey(call.actor)} may not name ${quote(role)} in a rule at ${quote(scope)}`;
      if (ladder !== undefined) {
        if (!(await this.ranksAtLeast(call, facts, ladder, role, scope))) throw refuse('escalation', `${what}: it ranks above its own on ladder ${quote(ladder)}`, `rule.${key}`);
      } else if (!(await facts.covers(call.actor, role, scope, call.ctx))) {
        throw refuse('escalation', `${what}: it does not hold every permission of the role there`, `rule.${key}`);
      }
    }
  }

  private async ranksAtLeast(call: Call, facts: RbacAdminFacts, ladder: string, role: string, scope: ResourceRef): Promise<boolean> {
    const wanted = rankOf(call.roles, ladder, role);
    // A role its ladder does not list has no rank anyone can reach; a ladder that does not apply at the
    // scope's type gives no rank there.
    if (wanted < 0 || !ladderAppliesAt(call.roles, ladder, scope)) return false;
    const key = `${ladder}\u0000${resourceKey(scope)}`;
    if (!call.ranks.has(key)) call.ranks.set(key, facts.effectiveRole(call.actor, ladder, scope, call.ctx));
    const own = await call.ranks.get(key)!;
    return own !== undefined && rankOf(call.roles, ladder, own) >= wanted;
  }

  // ---- removals ----

  private async removals(call: Call, c: AuthzCommand): Promise<void> {
    const { ctx, cfg, roles } = call;
    const planned = await plannedRemovals(c, ctx);
    // Rows whose tags or expiry change count for protectSystemRole and the rank check, besides the removed ones.
    const touched: Assignment[] = [...planned.revoke, ...planned.expire];
    if (c.kind === 'assignment.setTags' || c.kind === 'assignment.addTags' || c.kind === 'assignment.removeTags' || c.kind === 'assignment.setExpiry') {
      const row = await (await assignmentStore(ctx)).byId(readId(c.id));
      if (row) touched.push(row);
    }
    const linkRows = c.kind === 'link.update' && (c.tags !== undefined || c.expiresAt !== undefined) && planned.revoke.length === 0 ? (await linkGrants(readId(c.id), ctx, true)) ?? [] : [];
    touched.push(...linkRows);

    if (cfg.protectSystemRole) {
      const system = touched.find((a) => roles.roles.get(a.role)?.assignable === false);
      if (system) throw refuse('protected_role', `assignment ${quote(system.id)} holds the system role ${quote(system.role)}; only SYSTEM changes it`, idField(c));
    }

    // A new link expiry ends its grant rows; an extension among them was already ranked as a grant.
    const ending = [...planned.revoke, ...planned.expire, ...(c.kind === 'link.update' && c.expiresAt !== undefined ? linkRows : [])];
    const revoked = new Set(planned.revoke.map((a) => a.id));
    if (cfg.preventEscalation) await this.removalRanks(call, c, revoked, ending, touched);

    const until = 'expiresAt' in c ? readExpiry(c.expiresAt) : undefined;
    const removed = [
      ...planned.revoke.filter((a) => isLiveAt(a.expiresAt, ctx.now)),
      // Moving an expiry later takes nothing away; renewing a lapsed row is such a move.
      ...planned.expire.filter((a) => !(a.expiresAt != null && until != null && until.getTime() > a.expiresAt.getTime())),
    ];
    await this.keepsPrivilege(call, c, removed);
    // Last, so a removal the checks above refuse keeps their code.
    if (cfg.preventEscalation) await this.removalCovers(call, c, revoked, ending, touched);
  }

  private async keepsPrivilege(call: Call, c: AuthzCommand, removed: readonly Assignment[]): Promise<void> {
    const { ctx, cfg, roles } = call;
    if (cfg.keepHolders.length > 0 && removed.length > 0) await this.keepHolders(call, c, removed);
    if (cfg.privilegedPermission === undefined) return;
    const denials = await this.denials(call, c, cfg.privilegedPermission);
    if (removed.length === 0 && denials.length === 0) return;
    const permissions = await grantingPermissions(ctx, cfg.privilegedPermission);
    const memo = new Map<string, boolean>();
    const privileged = (role: string): boolean => {
      if (!memo.has(role)) memo.set(role, roles.roles.has(role) && !isDenyRoleDef(roles, role) && grantsPermission(roles, role, permissions));
      return memo.get(role)!;
    };
    const paths: Paths = { permissions, privileged };
    if (cfg.preventSelfLockout && (await this.locksOut(call, paths, removed, denials))) throw refuse('self_lockout', `${principalKey(call.actor)} would lose ${quote(cfg.privilegedPermission)}`, idField(c));
    if (
      cfg.preventLastPrivilegedRemoval &&
      (await this.lastHolder(
        call,
        paths,
        removed,
        denials.filter((d) => d.scope.type === GLOBAL.type),
      ))
    )
      throw refuse('last_holder', `no principal would keep ${quote(cfg.privilegedPermission)} at GLOBAL`, idField(c));
  }

  /** The denies of `permission` a command gives: a grant of a deny role, a later expiry of a deny row, joining a set that holds one. */
  private async denials(call: Call, c: AuthzCommand, permission: Permission): Promise<Denial[]> {
    const denies = (role: string) => deniesPermission(call.roles, role, permission);
    switch (c.kind) {
      case 'assignment.grant': {
        const role = readId(c.role, 'role');
        return denies(role) ? [{ subject: c.subject as AssignmentSubject, scope: readScope(c.scope, 'scope'), expiresAt: readExpiry(c.expiresAt) ?? null }] : [];
      }
      case 'assignment.setExpiry': {
        const row = await (await assignmentStore(call.ctx)).byId(readId(c.id));
        if (!row || !denies(row.role) || !extendsExpiry(row.expiresAt, c.expiresAt)) return [];
        return [{ subject: row.subject, scope: row.scope, expiresAt: readExpiry(c.expiresAt) ?? null }];
      }
      case 'set.addMember': {
        const set = c.set as { role?: unknown; scope?: unknown };
        const member = readPrincipal(c.member, 'member');
        const joined = readExpiry(c.expiresAt) ?? null;
        const rows = await this.setRows(call, readId(set.role, 'set.role'), readScope(set.scope, 'set.scope'));
        return rows.filter((r) => denies(r.role)).map((r) => ({ subject: member, scope: r.scope, expiresAt: earliest(r.expiresAt ?? null, joined) }));
      }
      default:
        return [];
    }
  }

  /**
   * A row a command revokes, re-expires or edits holds no ladder role ranking above the actor's
   * own at the row scope, over the closure its grant is ranked on (grantClosure: extends, lower ladder roles,
   * implies). A removed or re-expired row also takes the roles of the subject sets it makes its subject
   * a member of (setRows); each is ranked the same way, over its closure at its own scope. Expired rows count.
   */
  private async removalRanks(call: Call, c: AuthzCommand, revoked: ReadonlySet<string>, ending: readonly Assignment[], touched: readonly Assignment[]): Promise<void> {
    if (touched.length === 0) return;
    const facts = await this.facts(call.ctx);
    const field = (a: Assignment): string | undefined => {
      if (c.kind !== 'assignment.grant' && c.kind !== 'set.addMember') return idField(c);
      return revoked.has(a.id) ? 'replaceLadder' : 'expiresAt';
    };
    const check = async (a: Assignment, role: string, scope: ResourceRef, via: string): Promise<void> => {
      const ladder = call.roles.ladderOf(role);
      if (ladder === undefined || (await this.ranksAtLeast(call, facts, ladder, role, scope))) return;
      const row = isLinkSubject(a.subject) ? `link ${quote((a.subject as PrincipalRef).id)}` : `assignment ${quote(a.id)}`;
      const what = `${principalKey(call.actor)} may not ${revoked.has(a.id) ? 'revoke' : 'change'} ${quote(a.role)} at ${quote(a.scope)} (${row})`;
      throw refuse('escalation', `${what}: ${via} ranks above its own on ladder ${quote(ladder)}`, field(a));
    };
    const closureOf = async (role: string, scope: ResourceRef): Promise<readonly string[]> => {
      const holds = (ladder: string, name: string) => this.ranksAtLeast(call, facts, ladder, name, scope);
      // The role itself first, defined or not, so a role its ladder lists but no store defines stays ranked.
      return [...new Set([role, ...(await grantClosure(call.roles, role, holds)).defs.map((d) => d.name)])];
    };
    const closures = new Map<string, Promise<readonly string[]>>();
    const ranked = (role: string, scope: ResourceRef): Promise<readonly string[]> => {
      const key = `${role}\u0000${resourceKey(scope)}`;
      if (!closures.has(key)) closures.set(key, closureOf(role, scope));
      return closures.get(key)!;
    };
    for (const a of touched) {
      for (const name of await ranked(a.role, a.scope)) await check(a, name, a.scope, name === a.role ? 'the role' : `the role gives ${quote(name)}, which`);
    }
    for (const a of ending) {
      if (!(await this.joinsSets(call, a.subject))) continue;
      for (const t of await this.setRows(call, a.role, a.scope)) {
        const held = `the set holds ${quote(t.role)} at ${quote(t.scope)}, which`;
        for (const name of await ranked(t.role, t.scope)) await check(a, name, t.scope, name === t.role ? held : `${held} gives ${quote(name)}, which`);
      }
    }
  }

  /**
   * A $global role on no ladder has no rank to compare, so only an actor that covers it takes it from another account or
   * a set, directly or by ending the membership of a set that holds it or lies in one that does. Roles below $global stay
   * with whoever manages their scope. Exempt: the actor's own rows, sets the actor is a member of, share links, and rows
   * the model ignores.
   * Lifting a deny gives permissions back, so the actor's own deny rows are checked; ending a set membership is not, or a
   * team could add a member it cannot remove.
   */
  private async removalCovers(call: Call, c: AuthzCommand, revoked: ReadonlySet<string>, ending: readonly Assignment[], touched: readonly Assignment[]): Promise<void> {
    const { actor, ctx, roles } = call;
    const facts = await this.facts(ctx);
    // One command can end many memberships of a set, so each role is asked once.
    const covered = new Map<string, Promise<boolean>>();
    const covers = (role: string): Promise<boolean> => {
      if (!covered.has(role)) covered.set(role, facts.covers(actor, role, GLOBAL, ctx));
      return covered.get(role)!;
    };
    let mine: Promise<ReadonlySet<string>> | undefined;
    const isMember = async (set: AssignmentSubject): Promise<boolean> => (await (mine ??= this.setsOf(call, actor))).has(subjectKeyOf(set));
    // An expiry nobody can read has not passed.
    const ended = (a: Assignment): boolean => a.expiresAt != null && a.expiresAt.getTime() <= ctx.now.getTime();
    const above = async (a: Assignment): Promise<boolean> => a.scope.type === GLOBAL.type && roles.ladderOf(a.role) === undefined && !ended(a) && honoured(roles, a) && !(await covers(a.role));
    const denies = (a: Assignment): boolean => isDenyRoleDef(roles, a.role);
    const until = 'expiresAt' in c ? readExpiry(c.expiresAt) : undefined;
    const lifts = (a: Assignment): boolean => revoked.has(a.id) || (until != null && (a.expiresAt == null || until.getTime() < a.expiresAt.getTime()));
    const own = (a: Assignment): boolean => !isSetSubject(a.subject) && principalKey(a.subject) === principalKey(actor);
    const exempt = (a: Assignment): boolean => isLinkSubject(a.subject) || (denies(a) ? !lifts(a) : own(a));
    const refusal = (a: Assignment, which: string) => refuse('escalation', `${principalKey(actor)} may not ${revoked.has(a.id) ? 'revoke' : 'change'} ${quote(a.role)} at ${quote(a.scope)} (assignment ${quote(a.id)}): it does not hold every permission of ${which}`, idField(c));
    for (const a of touched) {
      if (!exempt(a) && (await above(a))) throw refusal(a, 'the role there');
    }
    for (const a of ending) {
      if (exempt(a) || !(await this.joinsSets(call, a.subject))) continue;
      for (const held of await this.setRows(call, a.role, a.scope)) {
        if (!denies(held) && (await above(held)) && !(await isMember(held.subject))) throw refusal(a, `${quote(held.role)}, which the set holds at ${quote(held.scope)}`);
      }
    }
  }

  /**
   * A removed row lies on one of the actor's paths to privilegedPermission: an own row of a privileged role,
   * an own row that makes the actor a member of a set holding a privileged row, or a privileged row of a set
   * the actor is a member of. Another path does not save the removal: whether the model honours it (tags,
   * provenance, relations, caps, its expiry) is beyond the guard, so an actor with two paths is refused too.
   * A deny that reaches the actor locks it out when the actor holds such a path at any scope.
   */
  private async locksOut(call: Call, paths: Paths, removed: readonly Assignment[], denials: readonly Denial[]): Promise<boolean> {
    for (const a of removed) {
      if (isSetSubject(a.subject)) {
        if (paths.privileged(a.role) && (await this.setMembers(call, a.subject.set, call.actor)).length > 0) return true;
        continue;
      }
      if (!sameSubject(a.subject, call.actor)) continue;
      if (paths.privileged(a.role)) return true;
      if ((await this.setRows(call, a.role, a.scope)).some((s) => paths.privileged(s.role))) return true;
    }
    for (const d of denials) if (await this.deniedTo(call, call.actor, d)) return this.holdsPath(call, paths);
    return false;
  }

  /** The actor has a path to privilegedPermission at some scope: a row of its own or of its wildcard, or a set such a row makes it a member of. */
  private async holdsPath(call: Call, paths: Paths): Promise<boolean> {
    const store = await assignmentStore(call.ctx);
    for (const subject of [
      { type: call.actor.type, id: call.actor.id },
      { type: call.actor.type, id: '*' },
    ]) {
      for (const a of (await store.find({ subject, at: call.ctx.now })).items) {
        if (!honoured(call.roles, a)) continue;
        if (paths.privileged(a.role)) return true;
        if ((await this.setRows(call, a.role, a.scope)).some((s) => paths.privileged(s.role))) return true;
      }
    }
    return false;
  }

  /**
   * A removed row lies on a path to privilegedPermission at GLOBAL (a GLOBAL row of a role that grants it or a
   * permission implying it, to a principal or to a set the principal is a member of; rows the model ignores
   * make no path), and no principal keeps a path the model surely honours: rows that avoid the removed ones, a
   * grant without conditions (surelyGrantsPermission), no share link (it acts only inside its scope), and rows
   * that last at least as long as the removed rows on a path would; and its account in service (anyInService).
   */
  private async lastHolder(call: Call, paths: Paths, removed: readonly Assignment[], denials: readonly Denial[]): Promise<boolean> {
    const store = await assignmentStore(call.ctx);
    const gone = new Set(removed.map((a) => a.id));
    const lost: Assignment[] = [];
    const kept: { holder: PrincipalRef; global: Assignment; rows: readonly Assignment[] }[] = [];
    const path = (holder: AssignmentSubject, global: Assignment, rows: readonly Assignment[]) => {
      if (isSetSubject(holder)) return;
      const hit = rows.filter((r) => gone.has(r.id));
      if (hit.length > 0) lost.push(...hit);
      else kept.push({ holder, global, rows });
    };
    for (const role of call.roles.roles.keys()) {
      if (!paths.privileged(role)) continue;
      for (const a of (await store.find({ scope: GLOBAL, role, at: call.ctx.now })).items.filter((r) => honoured(call.roles, r))) {
        if (!isSetSubject(a.subject)) {
          path(a.subject, a, [a]);
          continue;
        }
        for (const m of await this.setMembers(call, a.subject.set)) path(m.subject, a, [a, m]);
      }
    }
    if (lost.length === 0 && denials.length === 0) return false;
    const ends = [...lost.map((r) => r.expiresAt ?? null), ...denials.map((d) => d.expiresAt)];
    const until = ends.some((e) => e === null) ? null : Math.max(...ends.map((e) => e!.getTime()));
    const lasts = (r: Assignment) => r.expiresAt == null || (until !== null && r.expiresAt.getTime() >= until);
    const sure = new Map<string, boolean>();
    const surely = (role: string): boolean => {
      if (!sure.has(role)) sure.set(role, surelyGrantsPermission(call.roles, role, paths.permissions, GLOBAL));
      return sure.get(role)!;
    };
    // A set member's live row carries the GLOBAL set row's role, so that role decides for both kinds of path. A wildcard row names no account.
    let holders = kept.filter(({ holder, global, rows }) => !isLinkSubject(holder) && holder.id !== '*' && surely(global.role) && rows.every(lasts)).map(({ holder }) => holder);
    if (denials.length > 0) {
      const left: PrincipalRef[] = [];
      for (const h of holders) if (!(await this.anyDenial(call, h, denials))) left.push(h);
      if (lost.length === 0 && left.length === holders.length) return false;
      holders = left;
    }
    return holders.length === 0 || !(await this.anyInService(call, holders));
  }

  private async anyDenial(call: Call, holder: PrincipalRef, denials: readonly Denial[]): Promise<boolean> {
    for (const d of denials) if (await this.deniedTo(call, holder, d)) return true;
    return false;
  }

  /** The deny reaches `who`: it names it, its wildcard, or a set `who` is a member of. */
  private async deniedTo(call: Call, who: PrincipalRef, d: Denial): Promise<boolean> {
    if (isSetSubject(d.subject)) return (await this.setMembers(call, d.subject.set, who)).length > 0;
    return sameSubject(d.subject, who);
  }

  /**
   * One AccountStatusSource call with the distinct holders; a holder it throws on, leaves out or reports out of
   * service does not count. Without a registered source every holder counts.
   */
  private async anyInService(call: Call, holders: readonly PrincipalRef[]): Promise<boolean> {
    const container = adminContainer(call.ctx);
    if (!container.hasRegistered(AccountStatusSource)) {
      this.warnNoAccountStatus();
      return true;
    }
    const refs = [...new Map(holders.map((h) => [principalKey(h), { type: h.type, id: h.id }])).values()];
    try {
      const source = (await container.resolve(AccountStatusSource)) as AccountStatusSource;
      const answers = await source.inService(refs);
      return refs.some((r) => answers.get(principalKey(r)) === true);
    } catch (e) {
      // Name and message only: the stack stays out of this log.
      const cause = e instanceof Error ? `${e.name}: ${e.message}` : typeof e;
      this.log.warn({ cause }, 'DefaultAdminGuard: the AccountStatusSource failed, so no remaining holder of the privileged permission counts: ${cause}');
      return false;
    }
  }

  private warnNoAccountStatus(): void {
    if (this.warnedNoAccountStatus) return;
    this.warnedNoAccountStatus = true;
    this.log.warn('DefaultAdminGuard: no AccountStatusSource is registered, so last_holder counts holders whose accounts are out of service (deactivated, banned, deleted)');
  }

  // ---- keep holders ----

  /** authz.admin.guard.keepHolders: every scope the command takes a holder path from keeps a holder. */
  private async keepHolders(call: Call, c: AuthzCommand, removed: readonly Assignment[]): Promise<void> {
    const gone = new Set(removed.map((a) => a.id));
    for (const rule of call.cfg.keepHolders) {
      if (!call.roles.roles.has(rule.role)) throw new AuthzConfigError(`Authz domain ${quote(call.ctx.domain)}: authz.admin.guard.keepHolders names role ${quote(rule.role)}, which no RoleStore defines`);
      for (const scope of await this.heldScopes(call, rule, removed)) {
        if (!(await this.keepsHolder(call, rule.role, scope, gone))) throw refuse('last_holder', `${quote(scope)} would keep no holder of ${quote(rule.role)} (authz.admin.guard.keepHolders)`, idField(c));
      }
    }
  }

  /** Scopes of `rule.scopeType` where a removed row gives `rule.role`, or where a set it leads into (or one above that) holds it. */
  private async heldScopes(call: Call, rule: KeepHolder, removed: readonly Assignment[]): Promise<ResourceRef[]> {
    const out = new Map<string, ResourceRef>();
    const add = (a: Assignment) => {
      if (a.scope.type === rule.scopeType && givesRole(call.roles, a.role, rule.role)) out.set(resourceKey(a.scope), a.scope);
    };
    for (const a of removed) add(a);
    for (const a of await this.heldFrom(call, [...new Set(removed.flatMap((r) => this.setsJoined(call, r.role, r.scope)))])) add(a);
    return [...out.values()];
  }

  /** Without the rows in `gone`, a live row at `scope` gives `role` to an account, or to a set with a live account member. */
  private async keepsHolder(call: Call, role: string, scope: ResourceRef, gone: ReadonlySet<string>): Promise<boolean> {
    const store = await assignmentStore(call.ctx);
    const rows = (await store.find({ scope, at: call.ctx.now })).items.filter((a) => !gone.has(a.id) && honoured(call.roles, a) && givesRole(call.roles, a.role, role));
    for (const a of rows) {
      if (isSetSubject(a.subject) ? await this.keepsMember(call, a.subject, gone) : isAccount(a.subject)) return true;
    }
    return false;
  }

  private async keepsMember(call: Call, set: SetOf, gone: ReadonlySet<string>): Promise<boolean> {
    const memberships = await optionalAdminService(call.ctx, MembershipStore);
    if (!memberships) return (await this.setMembers(call, set.set)).some((m) => !gone.has(m.id) && isAccount(m.subject));
    const setKey = subjectKeyOf(set);
    const accounts = (await memberships.membersOf(setKey, call.ctx.now)).filter(isAccountKey);
    if (accounts.length === 0) return false;
    // The closure table still holds this command's rows (the handler refreshes it after the guard): walk again without them.
    const assignments = await assignmentStore(call.ctx);
    const edges = async (keys: readonly string[]) =>
      membershipEdges(
        call.roles,
        (await assignments.forSubjectKeys(keys, call.ctx.now)).filter((a) => !gone.has(a.id)),
      );
    const after = await computeClosures(accounts, edges, call.maxSetDepth);
    return accounts.some((k) => (after.get(k) ?? []).some((r) => r.setKey === setKey));
  }

  private facts(ctx: AdminContext): Promise<RbacAdminFacts> {
    return requireAdminService(ctx, RbacAdminFacts, 'DefaultAdminGuard');
  }
}

/**
 * The new expiry (null: none) lies after the current one. Renewing a lapsed row or link is such a move: it
 * gives the role again, so the guard treats it as a grant. Moving it earlier is a removal instead.
 */
function extendsExpiry(current: Date | null | undefined, next: unknown): boolean {
  if (next === undefined || current == null) return false;
  const until = readExpiry(next);
  // An expiry the store could not read holds nothing, so any new one renews the row.
  return until == null || Number.isNaN(current.getTime()) || until.getTime() > current.getTime();
}

/** The earlier of two expiries; null is "never". */
function earliest(a: Date | null, b: Date | null): Date | null {
  if (a === null) return b;
  if (b === null) return a;
  return a.getTime() <= b.getTime() ? a : b;
}

/** The command adds a tag the row does not hold yet. */
function adds(row: Assignment, tags: unknown): boolean {
  const held = new Set(row.tags ?? []);
  return Array.isArray(tags) && tags.some((t) => !held.has(t as string));
}

const idField = (c: AuthzCommand): string | undefined => ('id' in c ? 'id' : undefined);
