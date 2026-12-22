import type { AuthorizationModel, IRCompileContext, Permission } from '@spinajs/authz';
import { defineOwn } from '@spinajs/util';

import { stableStringify } from '../canonical.js';
import { combineVotes, routeFor } from './combine.js';
import { principalNarrowing } from './principal.js';
import type { PrincipalOptions } from './principal.js';
import { GLOBAL_TYPE } from '../ir.js';
import type { CaveatDef, CaveatName, CombineIR, FieldRules, OpaqueRef, PolicyIR, PrincipalNarrowing, RelationDef, RelationName, SourceRef, TypeDef, TypeName } from '../ir.js';

/** A permission as one model grants and denies it; `merge` combines the models into one binding. */
export interface FragmentBinding {
  type: TypeName;
  /** The other resource types it binds the permission on, with the same `permit` and `deny` names. */
  also?: readonly TypeName[];
  /** The relation that permits; absent when the model only denies. */
  permit?: RelationName;
  /** The relation that denies, for models with deny effects. */
  deny?: RelationName;
  list?: boolean;
  fields?: FieldRules;
  source: SourceRef;
}

/** What one model (or the ORM adapter) contributes to the IR. */
export interface IRFragment {
  model: string;
  types?: Record<TypeName, TypeDef>;
  permissions?: Record<Permission, FragmentBinding>;
  caveats?: Record<CaveatName, CaveatDef>;
  /**
   * Relations and permissions every type but `$global` gets when no fragment defines the name (`can_P: parent->can_P`).
   * A relation and a permission of one name go on together: a role stored on every type and held here or above.
   */
  defaults?: TypeDef;
  roles?: PrincipalNarrowing['roles'];
  opaque?: OpaqueRef[];
  /**
   * Relations the fragment's rewrites read that another fragment may define, such as one a `RelationResolver` answers:
   * each lands only where no fragment defines its name on the type, as a relation or a permission.
   */
  fallbacks?: Record<TypeName, Record<RelationName, RelationDef>>;
}

export interface MergeOptions {
  /** Every model of the domain in combine order; a model without a fragment is listed in `opaque`. Default: the fragments' models. */
  models?: readonly string[];
  combine?: CombineIR;
  principal?: PrincipalOptions;
}

export interface MergeConflict {
  path: string;
  message: string;
}

/** The constant link of a root type to `$global` (G21): every object's parent is the one `$global` object. */
export const ROOT_SOURCE: RelationDef['source'] = Object.freeze({ kind: 'ancestor', via: GLOBAL_TYPE });


/** The relation that holds a combined permission on its type. */
export const permissionRelation = (permission: Permission): RelationName => `perm_${permission.replace(/[^A-Za-z0-9_]/g, '_')}`;

/**
 * Unions the fragments into one `PolicyIR`: adds the `$global` root type, gives every type without a `parent`
 * relation the constant `parent -> $global` link (G21), binds each permission on each of its types through the
 * `combine` route of that type (G5; a lone permitting relation directly) and lists models without a fragment as
 * opaque. The first definition of a relation, permission or caveat wins; a different later one is a conflict. A
 * fragment's `fallbacks` land only where no fragment defines the name.
 */
export function mergeFragments(fragments: readonly IRFragment[], options: MergeOptions = {}): { ir: PolicyIR; conflicts: MergeConflict[] } {
  const conflicts: MergeConflict[] = [];
  const ir: PolicyIR = {
    version: 1,
    types: { [GLOBAL_TYPE]: { relations: {}, permissions: {} } },
    permissions: {},
    caveats: {},
    combine: options.combine ?? { default: { algorithm: 'deny-overrides' } },
    principal: { ...principalNarrowing(options.principal), roles: {} },
    opaque: [],
  };
  const keep = keeper(conflicts);
  for (const f of fragments) addFragment(ir, f, keep);
  addFallbacks(ir, fragments, keep, conflicts);
  closeAtGlobal(ir);
  for (const f of fragments) if (f.defaults !== undefined) addDefaults(ir, f.defaults, f.types ?? {}, conflicts);
  for (const f of fragments) spreadRoles(ir, f);
  bindPermissions(ir, fragments, options.models ?? fragments.map((f) => f.model), conflicts);
  const compiled = new Set(fragments.map((f) => f.model));
  for (const m of options.models ?? []) if (!compiled.has(m)) ir.opaque.push({ kind: 'model', name: m });
  return { ir, conflicts };
}

type Keep = <T>(into: Record<string, T>, key: string, value: T, path: string) => void;

function keeper(conflicts: MergeConflict[]): Keep {
  return <T>(into: Record<string, T>, key: string, value: T, path: string): void => {
    if (!Object.hasOwn(into, key)) defineOwn(into, key, value);
    else if (stableStringify(into[key]) !== stableStringify(value)) conflicts.push({ path, message: `${path} is defined differently by two models; the first definition is kept` });
  };
}

function addFragment(ir: PolicyIR, f: IRFragment, keep: Keep): void {
  for (const [type, def] of Object.entries(f.types ?? {})) {
    if (!Object.hasOwn(ir.types, type)) keep(ir.types, type, { relations: {}, permissions: {} }, `types.${type}`);
    for (const [name, rel] of Object.entries(def.relations)) keep(ir.types[type].relations, name, rel, `types.${type}.relations.${name}`);
    for (const [name, rw] of Object.entries(def.permissions)) keep(ir.types[type].permissions, name, rw, `types.${type}.permissions.${name}`);
  }
  for (const [name, c] of Object.entries(f.caveats ?? {})) keep(ir.caveats, name, c, `caveats.${name}`);
  for (const [role, relations] of Object.entries(f.roles ?? {})) ir.principal.roles[role] = [...(ir.principal.roles[role] ?? []), ...relations];
  ir.opaque.push(...(f.opaque ?? []));
}

/** Every fragment is in already, so a name found here is either a fragment's (kept) or an earlier fallback's (compared). */
function addFallbacks(ir: PolicyIR, fragments: readonly IRFragment[], keep: Keep, conflicts: MergeConflict[]): void {
  const placed = new Set<string>();
  for (const f of fragments) for (const [type, relations] of Object.entries(f.fallbacks ?? {})) addFallbacksOf(ir, type, relations, placed, keep, conflicts);
}

function addFallbacksOf(ir: PolicyIR, type: TypeName, relations: Record<RelationName, RelationDef>, placed: Set<string>, keep: Keep, conflicts: MergeConflict[]): void {
  if (!Object.hasOwn(ir.types, type)) keep(ir.types, type, { relations: {}, permissions: {} }, `types.${type}`);
  const def = ir.types[type];
  for (const [name, rel] of Object.entries(relations)) {
    const key = `${type}#${name}`;
    // Fallbacks land before closeAtGlobal, which would then skip the type: a resolver `parent` would cut its ancestry.
    if (name === 'parent') {
      conflicts.push({ path: `types.${type}.relations.${name}`, message: `a fallback relation cannot be named parent; ${type}#parent is left to the ancestry` });
      continue;
    }
    if (!placed.has(key) && (Object.hasOwn(def.relations, name) || Object.hasOwn(def.permissions, name))) continue;
    keep(def.relations, name, rel, `types.${type}.relations.${name}`);
    placed.add(key);
  }
}

function addDefaults(ir: PolicyIR, defaults: TypeDef, mine: Record<TypeName, TypeDef>, conflicts: MergeConflict[]): void {
  const names = [...new Set([...Object.keys(defaults.relations), ...Object.keys(defaults.permissions)])];
  for (const [type, def] of Object.entries(ir.types)) {
    if (type === GLOBAL_TYPE) continue;
    for (const name of names) {
      if (Object.hasOwn(def.relations, name) || Object.hasOwn(def.permissions, name)) {
        if (hidesDefault(def, defaults, Object.hasOwn(mine, type) ? mine[type] : undefined, name)) {
          const path = `types.${type}.relations.${name}`;
          conflicts.push({ path, message: `${path} is defined differently by two models; the first definition is kept` });
        }
        continue;
      }
      if (Object.hasOwn(defaults.relations, name)) def.relations[name] = defaults.relations[name];
      if (Object.hasOwn(defaults.permissions, name)) def.permissions[name] = defaults.permissions[name];
    }
  }
}

/** A default relation is a role held at any node, a default permission a role's reach: a name another model defines otherwise would stand in for it silently. */
function hidesDefault(def: TypeDef, defaults: TypeDef, mine: TypeDef | undefined, name: string): boolean {
  const same = Object.hasOwn(def.relations, name) && stableStringify(def.relations[name]) === stableStringify(defaults.relations[name]);
  const ours = mine !== undefined && (Object.hasOwn(mine.relations, name) || Object.hasOwn(mine.permissions, name));
  return (Object.hasOwn(defaults.relations, name) && !same) || (!ours && !Object.hasOwn(defaults.relations, name) && Object.hasOwn(defaults.permissions, name) && Object.hasOwn(def.relations, name));
}

/** A role whose relation a fragment hands to every type through `defaults` is held wherever that relation landed, so a ceiling's `roles` reach it there. */
function spreadRoles(ir: PolicyIR, f: IRFragment): void {
  const everywhere = f.defaults?.relations ?? {};
  for (const [role, relations] of Object.entries(f.roles ?? {})) {
    for (const { relation } of relations) {
      if (!Object.hasOwn(everywhere, relation)) continue;
      const types = Object.keys(ir.types)
        .filter((type) => type !== GLOBAL_TYPE && ir.types[type].relations[relation] === everywhere[relation])
        .sort();
      ir.principal.roles[role] = [...ir.principal.roles[role], ...types.map((type) => ({ type, relation }))];
    }
  }
}

function closeAtGlobal(ir: PolicyIR): void {
  for (const [type, def] of Object.entries(ir.types)) {
    if (type === GLOBAL_TYPE || Object.hasOwn(def.relations, 'parent') || Object.hasOwn(def.permissions, 'parent')) continue;
    def.relations.parent = { allowed: [GLOBAL_TYPE], source: ROOT_SOURCE };
  }
}

type Vote = FragmentBinding & { model: string };

function bindPermissions(ir: PolicyIR, fragments: readonly IRFragment[], order: readonly string[], conflicts: MergeConflict[]): void {
  const rank = (model: string): number => (order.includes(model) ? order.indexOf(model) : order.length);
  const sorted = [...fragments].sort((a, b) => rank(a.model) - rank(b.model));
  const byPermission = new Map<Permission, Map<TypeName, Vote[]>>();
  for (const f of sorted) {
    for (const [p, b] of Object.entries(f.permissions ?? {})) {
      const types = byPermission.get(p) ?? new Map<TypeName, Vote[]>();
      for (const type of [b.type, ...(b.also ?? [])]) types.set(type, [...(types.get(type) ?? []), { ...b, type, model: f.model }]);
      byPermission.set(p, types);
    }
  }
  for (const [permission, types] of byPermission) {
    const [[primary, first], ...others] = [...types];
    const all = [...types.values()].flat();
    const fields = all.find((b) => b.fields !== undefined)?.fields;
    const relation = bindOn(ir, permission, primary, first, conflicts);
    const also = others.map(([type, votes]): [TypeName, RelationName] => [type, bindOn(ir, permission, type, votes, conflicts)]);
    ir.permissions[permission] = {
      type: primary,
      relation,
      ...(also.length === 0 ? {} : { also: Object.fromEntries(also) }),
      list: all.some((b) => b.list === true),
      source: first[0].source,
      ...(fields === undefined ? {} : { fields }),
    };
  }
}

/** The relation that grants `permission` on `type`: a lone permitting model's own, else `perm_<P>` over the votes of that type. */
function bindOn(ir: PolicyIR, permission: Permission, type: TypeName, votes: readonly Vote[], conflicts: MergeConflict[]): RelationName {
  const rewrite = combineVotes(routeFor(ir.combine, type), votes);
  if ('computed' in rewrite) return rewrite.computed;
  const relation = permissionRelation(permission);
  if (Object.hasOwn(ir.types[type].relations, relation) || Object.hasOwn(ir.types[type].permissions, relation)) conflicts.push({ path: `types.${type}.permissions.${relation}`, message: `${relation} is already defined; ${permission} overwrites it` });
  ir.types[type].permissions[relation] = rewrite;
  return relation;
}

/**
 * The fragments of `models` (their optional `toIR`), merged. `context(model)` gives each model its compile context.
 * A model without `toIR` is opaque.
 */
export async function compileModels(models: readonly AuthorizationModel[], context: (model: AuthorizationModel) => IRCompileContext, extra: readonly IRFragment[] = [], options: Omit<MergeOptions, 'models'> = {}): Promise<{ ir: PolicyIR; conflicts: MergeConflict[] }> {
  const fragments: IRFragment[] = [];
  for (const m of models) if (typeof m.toIR === 'function') fragments.push((await m.toIR(context(m))) as IRFragment);
  return mergeFragments([...fragments, ...extra], { ...options, models: models.map((m) => m.name) });
}
