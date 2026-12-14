import { GLOBAL_OBJECT, GLOBAL_TYPE, parseSubjectTypeRef } from '@spinajs/authz-ir';
import type { ObjectRef, PolicyIR, RelationDef, Rewrite, TypeName } from '@spinajs/authz-ir';

import { ANY_PRINCIPAL_TYPE } from '../witness.js';

/**
 * `k` objects per declared type (`$global` has its one) and, for a type with a marked `self` relation, its companion after
 * them; the principal and the resource. A principal of a type the IR does not declare stands outside the objects.
 */
export interface Universe {
  readonly k: number;
  readonly objects: Readonly<Record<TypeName, readonly ObjectRef[]>>;
  readonly principal: ObjectRef;
  /** The principal that acts when it is not `principal` (an agent under `inherit`, a request's `actor`); absent, the principal acts. */
  readonly actor?: ObjectRef;
  /** The companions the principal may carry, one per type; the model's `k:<type>` says which it carries. */
  readonly companions?: readonly ObjectRef[];
  readonly resource: ObjectRef;
}

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

const initial = (type: TypeName): string => /[a-z]/i.exec(type)?.[0].toLowerCase() ?? 'x';

function objects(ir: PolicyIR, k: number): Record<TypeName, ObjectRef[]> {
  const out: Record<TypeName, ObjectRef[]> = {};
  for (const type of Object.keys(ir.types)) out[type] = type === GLOBAL_TYPE ? [GLOBAL_OBJECT] : Array.from({ length: k }, (_, i) => ({ type, id: `${initial(type)}${i + 1}` }));
  return out;
}

/** A rewrite that admits every principal, `{ intersection: [] }` (what `abacToIR` emits), anywhere inside `r`. */
function admitsAnyone(r: Rewrite): boolean {
  if ('intersection' in r) return r.intersection.length === 0 || r.intersection.some(admitsAnyone);
  if ('union' in r) return r.union.some(admitsAnyone);
  if ('exclusion' in r) return admitsAnyone(r.exclusion.base) || admitsAnyone(r.exclusion.subtract);
  if ('caveat' in r) return admitsAnyone(r.of);
  if ('priority' in r) return r.priority.some((e) => admitsAnyone(e.when));
  return false;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every path a caveat compares (attributes and refs), each with the string literals it is compared with. */
function comparisons(ir: PolicyIR): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const note = (path: string, values: readonly unknown[]): void => {
    const seen = out.get(path) ?? new Set<string>();
    for (const v of values) if (typeof v === 'string') seen.add(v);
    out.set(path, seen);
  };
  const walk = (c: unknown): void => {
    if (!isRecord(c)) return;
    if (typeof c.attr === 'string') {
      for (const [op, v] of Object.entries(c)) {
        if (op === 'attr') continue;
        if (isRecord(v) && typeof v.ref === 'string') {
          note(c.attr, []);
          note(v.ref, []);
        } else note(c.attr, Array.isArray(v) ? v : [v]);
      }
    }
    for (const items of [c.all, c.any]) if (Array.isArray(items)) items.forEach(walk);
    walk(c.not);
  };
  for (const def of Object.values(ir.caveats)) walk(def.expr);
  return out;
}

/** Every type a caveat's `principalTypes` list. */
function targetTypes(ir: PolicyIR): Set<TypeName> {
  return new Set(Object.values(ir.caveats).flatMap((def) => def.principalTypes ?? []));
}

/**
 * The types whose stored subjects hold a relation marked `companionsHold` for the principal they accompany: the
 * direct and wildcard subject types, and the own type of a `self` relation. None where the domain refuses companions.
 */
export function companionHolders(ir: PolicyIR): TypeName[] {
  if (ir.principal.companions === 'refuse') return [];
  const out = new Set<TypeName>();
  for (const [name, type] of Object.entries(ir.types)) {
    for (const rel of Object.values(type.relations)) if (rel.companionsHold === true) for (const t of heldBy(name, rel)) out.add(t);
  }
  return [...out].sort();
}

const heldBy = (type: TypeName, rel: RelationDef): TypeName[] =>
  rel.source.kind === 'self' ? [type] : rel.allowed.map(parseSubjectTypeRef).flatMap((a) => (a.relation === undefined && a.type !== GLOBAL_TYPE ? [a.type] : []));

/** The companions a universe places: one of each type that holds a marked relation or that a caveat's `principalTypes` list. */
function companionsOf(ir: PolicyIR): ObjectRef[] {
  if (ir.principal.companions === 'refuse') return [];
  return [...new Set([...companionHolders(ir), ...targetTypes(ir)])].sort().map((type) => ({ type, id: `${type}~companion` }));
}

/** Whether the subject is the principal or one of the companions it may carry. */
export function namesPrincipal(u: Universe, s: ObjectRef): boolean {
  return [u.principal, ...(u.companions ?? [])].some((p) => p.type === s.type && p.id === s.id);
}

/** A principal type nothing in the policy names: it stands for every such type. */
function unnamed(taken: ReadonlySet<TypeName>): TypeName {
  let type = ANY_PRINCIPAL_TYPE;
  while (taken.has(type)) type = `${type}~`;
  return type;
}

/** The types a caveat names, and one it does not, join the principal types. */
function addNamed(out: Set<TypeName>, named: Iterable<TypeName>): void {
  const types = [...named];
  if (types.length === 0) return;
  for (const t of types) out.add(t);
  out.add(unnamed(out));
}

/**
 * Types a principal can have: direct and wildcard subjects of stored relations, and types with a `self` relation.
 * A subject type the IR does not declare counts as well: a compiled RBAC policy names `user` in `allowed` lists only.
 */
export function principalTypes(ir: PolicyIR): TypeName[] {
  const out = new Set<TypeName>();
  for (const [name, type] of Object.entries(ir.types)) {
    for (const rel of Object.values(type.relations)) {
      for (const a of rel.allowed.map(parseSubjectTypeRef)) if (a.relation === undefined && a.type !== GLOBAL_TYPE) out.add(rel.source.kind === 'self' ? name : a.type);
    }
  }
  // Where companions are refused a caveat reads principal.type as the principal's own type, so each type it names is
  // searched, and one it does not name; the types `principalTypes` list are searched always, as the evaluator matches
  // them against companions too.
  const named = ir.principal.companions === 'refuse' ? [...(comparisons(ir).get('principal.type') ?? [])] : [];
  addNamed(out, new Set([...named, ...targetTypes(ir)]));
  // An anyone term admits any principal. Every tuple of the search is free, so a principal of a named type that holds
  // none stands for one of any other type while reading principal.type is refused; only a policy that names no type
  // needs one to search with.
  if (out.size === 0 && Object.values(ir.types).some((t) => Object.values(t.permissions).some(admitsAnyone))) out.add(ANY_PRINCIPAL_TYPE);
  return [...out].sort();
}

/** Who may act apart from the principal where a caveat reads `actor.*`: each type `actor.type` is compared with, and one type none names. */
export function actorTypes(ir: PolicyIR): TypeName[] {
  const read = comparisons(ir);
  if (![...read.keys()].some((path) => path.startsWith('actor.'))) return [];
  const out = new Set(read.get('actor.type') ?? []);
  out.add(unnamed(out));
  return [...out].sort();
}

/**
 * The universes a bounded query searches for one resource type: one per principal type, and when the principal
 * and the resource share a type, both the principal as the resource and a resource apart from it. By symmetry the
 * first objects stand for any.
 */
export function universes(ir: PolicyIR, k: number, resourceType: TypeName): Universe[] {
  const all = objects(ir, k);
  if (!own(all, resourceType)) return [];
  // No literal a policy can write starts with '~', and the model's value of actor.id renames the actor anyway.
  const actors: Array<ObjectRef | undefined> = [undefined, ...actorTypes(ir).map((type) => ({ type, id: '~actor' }))];
  const companions = companionsOf(ir);
  const selfHolding = companions.filter((c) => own(ir.types, c.type) && Object.values(ir.types[c.type].relations).some((r) => r.companionsHold === true && r.source.kind === 'self'));
  // A marked self relation holds for a companion that is the object itself, so arrows and subject sets reach it as
  // one; appended, it leaves the principal and the first objects in place.
  const reached = Object.fromEntries(Object.entries(all).map(([type, list]) => [type, [...list, ...selfHolding.filter((c) => c.type === type)]]));
  const selfHeld = selfHolding.find((c) => c.type === resourceType);
  const out: Universe[] = [];
  for (const type of principalTypes(ir)) {
    // No relation holds on an undeclared type, so its principal needs no objects of its type beside it.
    const principal = own(all, type) ? all[type][0] : { type, id: `${initial(type)}1` };
    for (const actor of actors) {
      const base = { k, objects: reached, principal, ...(actor === undefined ? {} : { actor }), ...(companions.length === 0 ? {} : { companions }) };
      out.push({ ...base, resource: all[resourceType][0] });
      if (type === resourceType && all[type].length > 1) out.push({ ...base, resource: all[resourceType][1] });
      if (selfHeld !== undefined) out.push({ ...base, resource: selfHeld });
    }
  }
  return out;
}
