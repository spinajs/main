import { GLOBAL } from '@spinajs/authz';
import type { IRCompileContext, Permission, PermissionRegistry, ResourceType } from '@spinajs/authz';
import { storedPolicyName } from '@spinajs/authz-ir';
import type { FragmentBinding, IRFragment, RelationDef, Rewrite, TypeDef } from '@spinajs/authz-ir';

import type { RuleDef } from './contracts.js';
import type { CompiledGrant, GrantIndex } from './model/grants.js';
import type { RoleGraph } from './model/roles.js';

export interface RbacIROptions {
  /** Default 'rbac'. */
  readonly model?: string;
  /** The assignment store the role relations read; default 'authz_assignment'. */
  readonly store?: string;
  /** `authz.rbac.principalTypes`: the principal and companion types an assignment may name; default `['user']`. */
  readonly principalTypes?: readonly string[];
  /** Rules (config and stored) the IR cannot express: each one that can match a permission makes it `unknown` where it would allow. */
  readonly rules?: readonly RuleDef[];
  /**
   * The name of a rule store outside config (DbRuleStore); `true` means `'db'`. Its rules are unknown at compile time, so
   * every permission gets the opaque deny term `stored:<model>:<store>`.
   */
  readonly storedRules?: boolean | string;
  /** `authz.rbac.setsWithin`: every role relation that admits a subject set states it, as the assignment handler enforces it. */
  readonly setsWithin?: readonly string[];
}

const GLOBAL_TYPE = GLOBAL.type;

/** The per-type relation a permission's plain grants reach (`can_invoice_read`). */
export const canRelation = (permission: Permission): string => `can_${permission.replace(/[^A-Za-z0-9_]/g, '_')}`;

/** Every RBAC role relation starts with it, so a role never shares a name with another model's relation (`owner`, `viewer`). */
export const ROLE_RELATION_PREFIX = 'role__';

/** The IR relation of a role: `role__owner` for `owner`. The name is not sanitised, so two roles never share one. */
export const roleRelation = (role: string): string => `${ROLE_RELATION_PREFIX}${role}`;

/** The relation that holds a permission's deny terms on its resource type, the stored rules' placeholder among them. */
export const rbacDenyRelation = (permission: Permission): string => `rbac_deny_${canRelation(permission).slice(4)}`;

const union = (items: Rewrite[]): Rewrite => (items.length === 0 ? { priority: [] } : items.length === 1 ? items[0] : { union: items });
const reach = (name: string): Rewrite => ({ tupleToUserset: { tupleset: 'parent', computed: name } });

/**
 * Roles become stored relations `role__<role>` (`roleRelation`) of the types they can be assigned at, backed by the
 * assignment table: the listed `scopeTypes`, or every type for a role that lists none, which the engine lets be held
 * at any node. A role whose assignment makes a set member is read at exactly its scope; a subject set is the holders
 * of the role, or of a role that holds it, at the set's scope. Each permission `P` gets `can_P` on every type: the
 * roles granting it plainly at that node, or the parent's `can_P` (merge's `defaults` puts `parent->can_P` on the types this model does not know). Grants
 * with `relation` become `role ∩ relation` at each resource type of the permission; the relation is declared as one a `RelationResolver`
 * answers wherever no other fragment defines it; deny roles the deny side. What the IR cannot express
 * (`on`, `requiresTag`, `grantedAt`, implied roles, ladder resource types, rules) is an `opaque` term, so the answer
 * there is `unknown`, never a guess.
 */
export function rbacToIR(graph: RoleGraph, grants: GrantIndex, registry: PermissionRegistry, options: RbacIROptions = {}): IRFragment {
  const model = options.model ?? 'rbac';
  const c = new Compiler(graph, grants, registry, options);
  for (const name of graph.names) c.role(name);
  const permissions: Record<Permission, FragmentBinding> = {};
  for (const p of c.permissionNames()) {
    const b = c.permission(p);
    if (b !== undefined) permissions[p] = { ...b, list: registry.get(p)?.list === true, source: { origin: `config:authz.${model}.roles` } };
  }
  return { model, types: c.types, defaults: c.defaults, permissions, roles: c.roles, opaque: c.opaque, ...(Object.keys(c.fallbacks).length === 0 ? {} : { fallbacks: c.fallbacks }) };
}

class Compiler {
  readonly types: Record<string, TypeDef> = { [GLOBAL_TYPE]: { relations: {}, permissions: {} } };
  readonly defaults: TypeDef = { relations: {}, permissions: {} };
  readonly roles: Record<string, Array<{ type: string; relation: string }>> = {};
  readonly opaque: Array<{ kind: 'rewrite'; name: string }> = [];
  readonly fallbacks: Record<string, Record<string, RelationDef>> = {};
  private readonly source: RelationDef['source'];
  /** Roles whose assignment makes a member of a set: a subjectSet role and every role that holds one in its closure. Their names are read at exactly one scope. */
  private readonly exact: ReadonlySet<string>;

  constructor(
    private readonly graph: RoleGraph,
    private readonly grants: GrantIndex,
    private readonly registry: PermissionRegistry,
    private readonly options: RbacIROptions,
  ) {
    this.source = { kind: 'tuples', store: options.store ?? 'authz_assignment' };
    this.exact = new Set(graph.names.filter((n) => graph.get(n)!.closure.some((c) => graph.get(c)!.def.subjectSet === true)));
  }

  private type(t: ResourceType): TypeDef {
    return (this.types[t] ??= { relations: {}, permissions: {} });
  }

  /** Where a role's assignments sit. */
  private at(role: string): readonly ResourceType[] {
    const r = this.graph.get(role)!;
    return r.assignable ? (r.scopeTypes ?? [GLOBAL_TYPE]) : [];
  }

  private subjects(): string[] {
    const sets = this.graph.names.filter((n) => this.graph.get(n)!.def.subjectSet === true).flatMap((n) => this.at(n).map((t) => `${t}#${roleRelation(n)}`));
    // An assignment to `<type>:*` holds for every principal of the type, as the engine's subject resolver reads it.
    const types = this.options.principalTypes ?? ['user'];
    return [...types, ...types.map((t) => `${t}:*`), ...sets];
  }

  /** A role's stored relation. RbacSubjectResolver reads the assignments of the principal's companions too (model/sets/resolver.ts). */
  private stored(): RelationDef {
    return { allowed: this.subjects(), source: this.source, companionsHold: true, ...this.setsWithin() };
  }

  private setsWithin(): Pick<RelationDef, 'setsWithin'> {
    const types = this.options.setsWithin ?? [];
    return types.length > 0 && this.subjects().some((s) => s.includes('#')) ? { setsWithin: [...types] } : {};
  }

  /** A role that lists no scope types may be held at any node (`assignmentProblem` refuses a type only for a role that lists some). */
  private anywhere(role: string): boolean {
    const r = this.graph.get(role)!;
    return r.assignable && r.scopeTypes === undefined;
  }

  /**
   * The stored relation at each scope type. A role that makes no set member also holds its reach there (`role` held
   * here or above) and hands the reach to every other type through `defaults`. A role in `exact` keeps the stored
   * relation alone under its name: a set is read under that name and has its members at exactly the set's scope.
   */
  role(name: string): void {
    const at = this.at(name);
    if (at.length === 0) return;
    const rel = roleRelation(name);
    const exact = this.exact.has(name);
    for (const t of at) {
      this.type(t).relations[rel] = this.stored();
      if (t !== GLOBAL_TYPE && !exact) this.type(t).permissions[rel] = { union: [{ this: true }, reach(rel)] };
    }
    if (this.anywhere(name)) {
      this.defaults.relations[rel] = this.stored();
      if (!exact) this.defaults.permissions[rel] = { union: [{ this: true }, reach(rel)] };
      // Its sets at a node would need `<type>#<role>` in every `allowed` list, for types this fragment does not know.
      if (this.graph.get(name)!.def.subjectSet === true) this.opaqueTerm(`rbac subject set ${name} without scopeTypes`);
    } else if (!exact) {
      if (!at.includes(GLOBAL_TYPE)) this.types[GLOBAL_TYPE].permissions[rel] ??= { priority: [] };
      this.defaults.permissions[rel] = reach(rel);
    }
    if (this.graph.get(name)!.def.subjectSet === true) this.membership(name, at);
    this.roles[name] = at.map((type) => ({ type, relation: rel }));
  }

  /** A set of `name` at a scope type: whoever holds `name` there, or a role that holds `name` in its closure and may be held there (the set resolver's rule). */
  private membership(name: string, at: readonly ResourceType[]): void {
    const through = this.graph.names.filter((n) => n !== name && this.at(n).length > 0 && this.graph.get(n)!.closure.includes(name));
    for (const t of at) {
      const here = through.filter((n) => this.at(n).includes(t) || this.anywhere(n));
      if (here.length > 0) this.type(t).permissions[roleRelation(name)] = { union: [{ this: true }, ...here.map((n): Rewrite => ({ computed: roleRelation(n) }))] };
    }
  }

  /** The name that reads `role` held here or above: the role's relation where it carries its reach, else a permission beside it. */
  private held(role: string): string {
    if (!this.exact.has(role)) return roleRelation(role);
    const name = `rbac_held_${role}`;
    const at = this.at(role);
    const here: Rewrite = { union: [{ computed: roleRelation(role) }, reach(name)] };
    for (const t of at) this.type(t).permissions[name] = t === GLOBAL_TYPE ? { computed: roleRelation(role) } : here;
    if (!at.includes(GLOBAL_TYPE)) this.types[GLOBAL_TYPE].permissions[name] ??= { priority: [] };
    this.defaults.permissions[name] = this.anywhere(role) ? here : reach(name);
    return name;
  }

  permissionNames(): Permission[] {
    const names = new Set<Permission>();
    for (const r of this.graph.names) for (const p of [...this.grants.permissions(r), ...this.grants.deniedPermissions(r)]) names.add(p);
    return [...names].sort();
  }

  /** The permit and deny relations of `p` on every resource type of its definition, with `can_p` laid along the scope chain. */
  permission(p: Permission): Omit<FragmentBinding, 'source' | 'list'> | undefined {
    const types = this.registry.get(p)?.types ?? [];
    if (types.length === 0) return undefined;
    const resourceType = types[0];
    this.relationsOf(p, types);
    for (const t of types) this.type(t);
    const can = canRelation(p);
    const { plain, local, anywhere } = this.grantsOf(p);
    for (const [t, terms] of plain) this.type(t).permissions[can] = t === GLOBAL_TYPE ? union(dedupe(terms)) : { union: [...dedupe([...terms, ...anywhere]), reach(can)] };
    this.types[GLOBAL_TYPE].permissions[can] ??= { priority: [] };
    this.defaults.permissions[can] = anywhere.length === 0 ? reach(can) : { union: [...dedupe(anywhere), reach(can)] };
    const out: Omit<FragmentBinding, 'source' | 'list'> = { type: resourceType, ...(types.length > 1 ? { also: types.slice(1) } : {}) };
    if (this.grants.granted(p)) out.permit = this.permitRelation(p, types, can, local);
    const deny = this.denyTerms(p);
    if (deny.length > 0) {
      const name = rbacDenyRelation(p);
      for (const t of types) this.type(t).permissions[name] = union(deny);
      out.deny = name;
    }
    return out;
  }

  /** Each relation a grant of `p` names, on each type `p` is bound to: a `RelationResolver` answers it unless a fragment defines it. */
  private relationsOf(p: Permission, types: readonly ResourceType[]): void {
    const relations = new Set(this.graph.names.filter((r) => this.graph.get(r)!.def.deny !== true).flatMap((r) => this.grants.grants(r, p).flatMap((g) => g.relations ?? [])));
    for (const t of types) for (const relation of relations) this.resolved(t, relation);
  }

  /** Rows a RelationResolver reads may name principals, their type wildcards and subject sets. */
  private resolved(t: ResourceType, relation: string): void {
    const at = (this.fallbacks[t] ??= {});
    at[relation] ??= { allowed: this.subjects(), source: { kind: 'resolver', type: t, relation } };
  }

  /** Plain grants of `p` by the scope types they sit at, those of roles held anywhere, and the restricted terms at the resource type. */
  private grantsOf(p: Permission): { plain: Map<ResourceType, Rewrite[]>; local: Rewrite[]; anywhere: Rewrite[] } {
    const plain = new Map<ResourceType, Rewrite[]>();
    const local: Rewrite[] = [];
    const anywhere: Rewrite[] = [];
    for (const role of this.graph.names) {
      const def = this.graph.get(role)!.def;
      if (def.deny === true) continue;
      for (const g of this.grants.grants(role, p)) {
        const term = this.grantTerm(role, g);
        if (term !== undefined) {
          local.push(term);
          continue;
        }
        for (const t of this.at(role)) plain.set(t, [...(plain.get(t) ?? []), { computed: roleRelation(role) }]);
        if (this.anywhere(role)) anywhere.push({ computed: roleRelation(role) });
      }
      if (def.implies?.some((i) => this.grants.grants(i.role, p).length > 0)) local.push(this.opaqueTerm(`rbac implies of role ${role}`));
    }
    return { plain, local, anywhere };
  }

  private permitRelation(p: Permission, types: readonly ResourceType[], can: string, local: Rewrite[]): string {
    const ladders = this.graph.ladders.filter((l) => l.resourceTypes !== undefined && l.roles.some((r) => this.grants.grants(r, p).length > 0));
    const extra = [...local, ...ladders.map((l) => this.opaqueTerm(`rbac ladder ${l.name} resourceTypes`))];
    if (extra.length === 0) return can;
    const name = `rbac_${can.slice(4)}`;
    for (const t of types) this.type(t).permissions[name] = { union: [{ computed: can }, ...extra] };
    return name;
  }

  /** Undefined for a plain grant; else the restricted term at the resource. */
  private grantTerm(role: string, g: CompiledGrant): Rewrite | undefined {
    const parts: Rewrite[] = [];
    if (g.relations !== undefined) parts.push(union(g.relations.map((r) => ({ computed: r }))));
    if (g.patterns !== undefined) parts.push(this.opaqueTerm(`rbac grant on of role ${role}`));
    if (g.requiresTag !== undefined) parts.push(this.opaqueTerm(`rbac grant requiresTag of role ${role}`));
    if (g.grantedAt !== undefined) parts.push(this.opaqueTerm(`rbac grant grantedAt of role ${role}`));
    if (parts.length === 0) return undefined;
    return { intersection: [{ computed: this.held(role) }, ...parts] };
  }

  private denyTerms(p: Permission): Rewrite[] {
    const terms: Rewrite[] = this.graph.names.filter((r) => this.graph.get(r)!.def.deny === true && this.grants.denies(r, p) && this.at(r).length > 0).map((r) => ({ computed: roleRelation(r) }));
    for (const rule of this.options.rules ?? []) if (rule.kind !== 'threshold' || rule.permissions === undefined || rule.permissions.includes(p)) terms.push(this.opaqueTerm(`rbac rule ${rule.id}`));
    const store = this.options.storedRules === true ? 'db' : this.options.storedRules;
    if (typeof store === 'string') terms.push(this.opaqueTerm(storedPolicyName(this.options.model ?? 'rbac', store)));
    return terms;
  }

  private opaqueTerm(name: string): Rewrite {
    if (!this.opaque.some((o) => o.name === name)) this.opaque.push({ kind: 'rewrite', name });
    return { opaque: name };
  }
}

function dedupe(terms: Rewrite[]): Rewrite[] {
  const seen = new Set<string>();
  return terms.filter((t) => {
    const k = JSON.stringify(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Rules compile to opaque deny terms, so a pending rule write changes no IR. Whoever compiles "as if committed"
 * is told, so that its reply can say the write was not checked. A scope.forget deletes the rules stored at its node
 * (RbacScopeForgetter), which is a rule write too.
 */
export function reportRuleWrites(pending: IRCompileContext['pending']): void {
  if (pending === undefined) return;
  for (const c of pending.commands) {
    if (c.kind === 'rule.put' || c.kind === 'rule.delete') pending.unchecked(c, 'rule writes');
    else if (c.kind === 'scope.forget') pending.unchecked(c, 'rules at the forgotten node');
  }
}
