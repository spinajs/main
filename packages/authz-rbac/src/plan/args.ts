import { compareStrings, isPlainObject as isObject, isStringArray, sortedUnique } from '@spinajs/util';

/** The list-plan term an RBAC grant compiles to. */
export const RBAC_ASSIGNMENT_PLAN_OP = 'rbac.assignment';

export interface RbacPlanRole {
  readonly role: string;
  /** Only assignments made at these scope types count (grantedAt, the role's scopeTypes). */
  readonly scopeTypes?: readonly string[];
  /** The counting assignment itself carries this tag (requiresTag). */
  readonly tag?: string;
  /** At the row's ancestors only, never at the row (implies with at: 'descendants'). */
  readonly descendantsOnly?: boolean;
  /** And the row's relation (owner, self or a column relation) holds one of the principals among `subjects` (a relation grant held at a scope). */
  readonly relation?: string;
}

/** Roles whose live assignments carry a tag for the principal in a row level security policy. */
export interface RbacTagHolders {
  readonly roles: readonly string[];
  /** The scope types these roles may be held at; absent: any. */
  readonly scopeTypes?: readonly string[];
}

export interface RbacAssignmentPlanArgs {
  /** subjectKeyOf keys whose assignments count: the principal's own and those of the sets it reaches. */
  readonly subjects: readonly string[];
  readonly roles: readonly RbacPlanRole[];
  /** Assignments at $global count too. */
  readonly global: boolean;
  /** The term subtracts (a deny role): an assignment whose expiry the database cannot read still counts, fail closed. */
  readonly deny?: true;
  /**
   * Row level security only: whose assignments count for a role's `tag` besides the granting one (the permit roles,
   * grouped by the scope types they may be held at). Absent: only the granting assignment's own tag counts.
   */
  readonly tagHolders?: readonly RbacTagHolders[];
}

const ARG_KEYS = ['subjects', 'roles', 'global', 'deny', 'tagHolders'];
const HOLDER_KEYS = ['roles', 'scopeTypes'];
const ROLE_KEYS = ['role', 'scopeTypes', 'tag', 'descendantsOnly', 'relation'];

const sorted = (list: readonly string[]): readonly string[] => Object.freeze(sortedUnique(list));

function canonicalHolders(groups: readonly RbacTagHolders[]): readonly RbacTagHolders[] {
  const out = new Map<string, RbacTagHolders>();
  for (const g of groups) {
    const group: RbacTagHolders = Object.freeze({ roles: sorted(g.roles), ...(g.scopeTypes ? { scopeTypes: sorted(g.scopeTypes) } : {}) });
    out.set(JSON.stringify(group), group);
  }
  return Object.freeze([...out].sort(([x], [y]) => compareStrings(x, y)).map(([, g]) => g));
}

/** Canonical args: equal plans are equal JSON (cache keys, statement caches). */
export function rbacPlanArgs(a: RbacAssignmentPlanArgs): RbacAssignmentPlanArgs {
  const roles = new Map<string, RbacPlanRole>();
  for (const r of a.roles) {
    const role: RbacPlanRole = Object.freeze({ role: r.role, ...(r.scopeTypes ? { scopeTypes: sorted(r.scopeTypes) } : {}), ...(r.tag !== undefined ? { tag: r.tag } : {}), ...(r.descendantsOnly ? { descendantsOnly: true } : {}), ...(r.relation ? { relation: r.relation } : {}) });
    roles.set(JSON.stringify(role), role);
  }
  const list = [...roles].sort(([x], [y]) => compareStrings(x, y)).map(([, r]) => r);
  return Object.freeze({ subjects: sorted(a.subjects), roles: Object.freeze(list), global: a.global, ...(a.deny === true ? { deny: true as const } : {}), ...(a.tagHolders === undefined ? {} : { tagHolders: canonicalHolders(a.tagHolders) }) });
}

/** @throws Error naming the problem, for anything but the exact shape: a compiler must not guess at args it does not know. */
export function parseRbacPlanArgs(args: unknown): RbacAssignmentPlanArgs {
  const fail = (problem: string): never => {
    throw new Error(`${RBAC_ASSIGNMENT_PLAN_OP}: ${problem}`);
  };
  if (!isObject(args)) return fail('args must be an object');
  const unknown = Object.keys(args).filter((k) => !ARG_KEYS.includes(k));
  if (unknown.length > 0) fail(`unknown args key(s) ${unknown.join(', ')}`);
  const names = (v: unknown, what: string): string[] => (isStringArray(v, { nonEmpty: true }) ? v : fail(`${what} must be an array of non-empty strings`));
  if (typeof args.global !== 'boolean') fail('global must be a boolean');
  if (args.deny !== undefined && args.deny !== true) fail('deny must be true when present');
  if (!Array.isArray(args.roles)) fail('roles must be an array');
  const roles = (args.roles as unknown[]).map((r, i): RbacPlanRole => {
    if (!isObject(r)) return fail(`roles[${i}] must be an object`);
    const extra = Object.keys(r).filter((k) => !ROLE_KEYS.includes(k));
    if (extra.length > 0) fail(`roles[${i}] has unknown key(s) ${extra.join(', ')}`);
    const { role, scopeTypes, tag, descendantsOnly, relation } = r;
    if (typeof role !== 'string' || role === '') fail(`roles[${i}].role must be a role name`);
    if (tag !== undefined && (typeof tag !== 'string' || tag === '' || tag.includes(','))) fail(`roles[${i}].tag must be a tag`);
    if (descendantsOnly !== undefined && descendantsOnly !== true) fail(`roles[${i}].descendantsOnly must be true when present`);
    if (relation !== undefined && (typeof relation !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(relation))) fail(`roles[${i}].relation must be a relation name`);
    return { role: role as string, ...(scopeTypes !== undefined ? { scopeTypes: names(scopeTypes, `roles[${i}].scopeTypes`) } : {}), ...(tag !== undefined ? { tag: tag as string } : {}), ...(descendantsOnly ? { descendantsOnly: true } : {}), ...(relation !== undefined ? { relation: relation as string } : {}) };
  });
  let tagHolders: RbacTagHolders[] | undefined;
  if (args.tagHolders !== undefined) {
    if (!Array.isArray(args.tagHolders)) fail('tagHolders must be an array');
    tagHolders = (args.tagHolders as unknown[]).map((g, i): RbacTagHolders => {
      if (!isObject(g)) return fail(`tagHolders[${i}] must be an object`);
      const extra = Object.keys(g).filter((k) => !HOLDER_KEYS.includes(k));
      if (extra.length > 0) fail(`tagHolders[${i}] has unknown key(s) ${extra.join(', ')}`);
      return { roles: names(g.roles, `tagHolders[${i}].roles`), ...(g.scopeTypes !== undefined ? { scopeTypes: names(g.scopeTypes, `tagHolders[${i}].scopeTypes`) } : {}) };
    });
  }
  // No deny role carries requiresTag (refuseDenyMixing), so a deny term with a tag was built by hand.
  if (args.deny === true && (tagHolders !== undefined || roles.some((r) => r.tag !== undefined))) fail('a deny term carries no tag or tagHolders');
  return rbacPlanArgs({ subjects: names(args.subjects, 'subjects'), roles, global: args.global as boolean, ...(args.deny === true ? { deny: true as const } : {}), ...(tagHolders === undefined ? {} : { tagHolders }) });
}
