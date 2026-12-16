import { compilePermissionGlob, isPermissionGlob } from '@spinajs/authz';
import type { Permission } from '@spinajs/authz';
import type { ObjectRef, OpaqueRef, PolicyIR, TupleSubjectRef, TypeName } from '@spinajs/authz-ir';

import { ANYONE, RewriteAutomaton, stateKey } from './graph.js';
import type { AcceptedTypes, Edge, StoredRead } from './graph.js';
import { explore, implies as exactImplies, onlyVia as exactOnlyVia, reachers } from './monotone.js';
import { namesRelation, selectedReachers } from './select.js';
import type { Encoder } from './smt/encode.js';
import { COMPANION } from './smt/caveats.js';
import { Unsupported, and, not, or } from './smt/formula.js';
import type { Formula } from './smt/formula.js';
import { narrowedImplies } from './narrowing.js';
import { bounded } from './smt/solve.js';
import type { BoundedOptions, BoundedQuery } from './smt/solve.js';
import { namesPrincipal } from './smt/universe.js';
import type { Universe } from './smt/universe.js';
import { confirm, matchesHolder, opaqueOf } from './verdict.js';
import { bindingViews } from './views.js';
import type { Counterexample, Verdict } from './verdict.js';
import { Objects, instantiate, outcome } from './witness.js';
import type { Scenario, WitnessTuple } from './witness.js';

export type Assertion =
  | { readonly kind: 'implies'; readonly a: Permission; readonly b: Permission; readonly narrowed?: true }
  | { readonly kind: 'separated'; readonly a: Permission; readonly b: Permission; readonly on: 'same-resource' }
  | { readonly kind: 'isolated'; readonly type: TypeName; readonly except: readonly string[] }
  | { readonly kind: 'onlyVia'; readonly permission: Permission; readonly holders: readonly string[] }
  | { readonly kind: 'never'; readonly holder: string; readonly permission: string };

/** Function-valued fields, so an assertions file can destructure them. */
export interface AssertionKit {
  /** Whoever may `a` on a resource may `b` on it; `narrowed: true` also quantifies over principals with a ceiling. */
  readonly implies: (a: Permission, b: Permission, options?: { narrowed?: boolean }) => Assertion;
  /** Nobody may both `a` and `b` on the same resource. */
  readonly separated: (a: Permission, b: Permission, options?: { on?: 'same-resource' }) => Assertion;
  /** A principal whose grants all sit under one object of `type` reaches nothing under another; `except` holders may cross. */
  readonly isolated: (type: TypeName, options?: { except?: readonly string[] }) => Assertion;
  /** Every way to `permission` goes through one of `holders`. */
  readonly onlyVia: (permission: Permission, holders: readonly string[]) => Assertion;
  /** `holder` alone never reaches `permission` (a glob such as `*:update`); `public` is the wildcard. */
  readonly never: (spec: { holder: string; permission: string }) => Assertion;
}

export interface AssertionSet {
  readonly assertions: readonly Assertion[];
}

const KIT: AssertionKit = {
  implies: (a, b, options) => (options?.narrowed === true ? { kind: 'implies', a, b, narrowed: true } : { kind: 'implies', a, b }),
  separated: (a, b, options) => ({ kind: 'separated', a, b, on: options?.on ?? 'same-resource' }),
  isolated: (type, options) => ({ kind: 'isolated', type, except: options?.except ?? [] }),
  onlyVia: (permission, holders) => ({ kind: 'onlyVia', permission, holders }),
  never: ({ holder, permission }) => ({ kind: 'never', holder, permission }),
};

const TENANT_TYPE = 'tenant';

/** Some relation keeps its subject sets under the objects of `type` that hold them (`RelationDef.setsWithin`). */
const keepsSetsWithin = (ir: PolicyIR, type: TypeName): boolean => Object.values(ir.types).some((t) => Object.values(t.relations).some((r) => r.setsWithin?.includes(type) === true));

/**
 * What `verifyAssertions` adds to an app's set: `isolated('tenant', { except: ['public'] })` when the policy states
 * the tenant rule (`authz.rbac.setsWithin: ['tenant']`) and the set states no `isolated` assertion of that type.
 * Public grants reach everyone by definition, and in an RBAC policy every role may be granted to `user:*`; the default
 * cannot tell those apart from a crossing set.
 */
export function defaultAssertions(ir: PolicyIR, set: AssertionSet): Assertion[] {
  if (!Object.prototype.hasOwnProperty.call(ir.types, TENANT_TYPE) || !keepsSetsWithin(ir, TENANT_TYPE)) return [];
  if (set.assertions.some((a) => a.kind === 'isolated' && a.type === TENANT_TYPE)) return [];
  return [KIT.isolated(TENANT_TYPE, { except: ['public'] })];
}

/** The default export of an app's `authz.assertions.ts`. */
export function defineAssertions(define: (kit: AssertionKit) => Assertion[]): AssertionSet {
  return { assertions: define(KIT) };
}

/** A plain JavaScript assertions file can put any value where a name belongs; a template literal throws on a symbol. */
const isText = (v: unknown): v is string => typeof v === 'string';
const written = (v: unknown): string => (isText(v) ? v : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v));

export function describeAssertion(a: Assertion): string {
  switch (a.kind) {
    case 'implies':
      return a.narrowed === true ? `implies(${written(a.a)}, ${written(a.b)}, narrowed)` : `implies(${written(a.a)}, ${written(a.b)})`;
    case 'separated':
      return `separated(${written(a.a)}, ${written(a.b)})`;
    case 'isolated':
      return `isolated(${written(a.type)}${a.except.length > 0 ? `, except ${a.except.map(written).join(', ')}` : ''})`;
    case 'onlyVia':
      return `onlyVia(${written(a.permission)}, [${a.holders.map(written).join(', ')}])`;
    case 'never':
      return `never(${written(a.holder)}, ${written(a.permission)})`;
  }
}

/** Only a string names something: an own-key lookup would turn `['org']` into `'org'`, which no engine matches. */
const own = (o: object, k: unknown): boolean => isText(k) && Object.prototype.hasOwnProperty.call(o, k);

/**
 * The names of `a` that select no permission of the IR. Every engine has no state for such a name and answers
 * `holds`, so a typo would read as a proof. Only `never` takes a glob; the other kinds look a name up as it is.
 */
function unknownPermissions(ir: PolicyIR, a: Assertion): unknown[] {
  const missing = (p: unknown): boolean => !own(ir.permissions, p);
  switch (a.kind) {
    case 'implies':
    case 'separated':
      return [...new Set([a.a, a.b])].filter(missing);
    case 'onlyVia':
      return missing(a.permission) ? [a.permission] : [];
    case 'never':
      return !isText(a.permission) || permissionsMatching(ir, a.permission).length === 0 ? [a.permission] : [];
    case 'isolated':
      return [];
  }
}

/** A selector `matchesHolder` can match: `public`, `role:<r>[@<t>]`, `[public:]<t>#<stored relation>` or `anyone:<t>#<permission>`. */
function namesHolder(ir: PolicyIR, selector: unknown): boolean {
  if (!isText(selector)) return false;
  if (selector === 'public') return true;
  const role = /^role:([^@]+)(?:@(.+))?$/.exec(selector);
  if (role !== null) return own(ir.principal.roles, role[1]) && ir.principal.roles[role[1]].some((r) => role[2] === undefined || r.type === role[2]);
  const term = /^(public:|anyone:)?([^#]+)#(.+)$/.exec(selector);
  if (term === null || !own(ir.types, term[2])) return false;
  // An anyone term is named after the rewrite that admits everyone; every other holder after the stored relation it reads.
  return own(term[1] === 'anyone:' ? ir.types[term[2]].permissions : ir.types[term[2]].relations, term[3]);
}

const shown = (name: unknown): string => (isText(name) && (name === '' || name.trim() !== name) ? `'${name}'` : written(name));

/** `AZV005` for the holders of `a` that name nothing: no reacher matches them, so `never` of one would hold. */
function unknownHolders(ir: PolicyIR, a: Assertion): Verdict | undefined {
  const selectors: readonly unknown[] = a.kind === 'never' ? [a.holder] : a.kind === 'onlyVia' ? a.holders : a.kind === 'isolated' ? a.except : [];
  const unknown = [...new Set(selectors)].filter((s) => !namesHolder(ir, s));
  if (unknown.length === 0) return undefined;
  return { result: 'unknown', engine: 'exact', opaque: [], code: 'AZV005', message: `${unknown.map(shown).join(', ')} ${unknown.length === 1 ? 'names' : 'name'} no role or relation of the policy` };
}

/** The exact engine first; what it leaves `unknown` goes to the bounded engine. A permission of several types is verified on each. */
export async function verifyAssertion(ir: PolicyIR, a: Assertion, options: BoundedOptions = {}): Promise<Verdict> {
  const unknown = unknownPermissions(ir, a);
  if (unknown.length > 0) {
    // Nothing was analysed, so no opaque part of the IR bears on this verdict.
    return { result: 'unknown', engine: 'exact', opaque: [], code: 'AZV006', message: `${unknown.map(shown).join(', ')} ${unknown.length === 1 ? 'names' : 'name'} no permission of the policy` };
  }
  if (a.kind === 'isolated' && !own(ir.types, a.type)) {
    return { result: 'unknown', engine: 'exact', opaque: [], code: 'AZV006', message: `${shown(a.type)} names no type of the policy` };
  }
  const holders = unknownHolders(ir, a);
  if (holders !== undefined) return holders;
  const views = bindingViews(ir);
  if (views.length === 1) return verifyIn(views[0], a, options);
  const verdicts: Verdict[] = [];
  for (const view of views) verdicts.push(await verifyIn(view, a, options));
  const verdict = combine(verdicts, ir);
  // A view's holds can carry a note (nothing was searched on that type); combine keeps the verdict only.
  const notes = [...new Set(verdicts.flatMap((v) => (v.result === 'holds' && v.message !== undefined ? [v.message] : [])))];
  return verdict.result === 'holds' && notes.length > 0 ? { ...verdict, message: notes.join('; ') } : verdict;
}

/** `a` on a view whose permissions are bound to one type each, once the whole IR named everything `a` names. */
async function verifyIn(ir: PolicyIR, a: Assertion, options: BoundedOptions): Promise<Verdict> {
  switch (a.kind) {
    case 'implies': {
      const plain = await orBounded(await exactImplies(ir, a.a, a.b), ir, { checks: [{ permission: a.a, allowed: true }, { permission: a.b, allowed: false }] }, options);
      if (a.narrowed !== true || plain.result === 'violated') return plain;
      const narrowed = await narrowedImplies(ir, a.a, a.b, options);
      return narrowed === undefined ? plain : { ...narrowed, opaque: mergeOpaque(plain.opaque, narrowed.opaque) };
    }
    case 'onlyVia':
      return onlyVia(ir, a.permission, a.holders, options);
    case 'never':
      return never(ir, a.holder, a.permission, options);
    case 'separated':
      return orBounded(await exactSeparated(ir, a.a, a.b), ir, { checks: [{ permission: a.a, allowed: true }, { permission: a.b, allowed: true }] }, options);
    case 'isolated':
      return isolated(ir, a.type, a.except, options);
  }
}

async function orBounded(exact: Verdict, ir: PolicyIR, query: BoundedQuery, options: BoundedOptions): Promise<Verdict> {
  if (exact.result !== 'unknown') return exact;
  const b = await bounded(ir, query, options);
  return { ...b, opaque: mergeOpaque(exact.opaque, b.opaque) };
}

function mergeOpaque(...lists: OpaqueRef[][]): OpaqueRef[] {
  const out: OpaqueRef[] = [];
  for (const o of lists.flat()) if (!out.some((x) => x.kind === o.kind && x.name === o.name)) out.push(o);
  return out;
}

/** Combines per-permission verdicts: any violation wins, then any unknown, else holds. */
function combine(verdicts: Verdict[], ir: PolicyIR): Verdict {
  const opaque = mergeOpaque(opaqueOf(ir), ...verdicts.map((v) => v.opaque));
  const pick = verdicts.find((v) => v.result === 'violated') ?? verdicts.find((v) => v.result === 'unknown');
  if (pick !== undefined) return { ...pick, opaque };
  const b = verdicts.find((v) => v.engine === 'bounded');
  return b === undefined ? { result: 'holds', engine: 'exact', opaque } : { result: 'holds', engine: 'bounded', bound: b.bound, opaque };
}

function permissionsMatching(ir: PolicyIR, glob: string): Permission[] {
  if (!isPermissionGlob(glob)) return Object.prototype.hasOwnProperty.call(ir.permissions, glob) ? [glob] : [];
  const match = compilePermissionGlob(glob);
  return Object.keys(ir.permissions).filter((p) => match(p)).sort();
}

async function never(ir: PolicyIR, holder: string, glob: string, options: BoundedOptions): Promise<Verdict> {
  const verdicts: Verdict[] = [];
  const m = new RewriteAutomaton(ir);
  for (const permission of permissionsMatching(ir, glob)) {
    // An anyone term needs no holder, so whoever the selector names reaches the permission through it.
    const { hits, exploration: ex } = selectedReachers(ir, m, permission, holder, true);
    const sure = hits.find((r) => !r.conditional);
    if (sure !== undefined) {
      const counterexample = await confirm(ir, sure.witness, { [permission]: 'allow' }, sure.paths[0]);
      verdicts.push({ result: 'violated', engine: 'exact', counterexample, opaque: [] });
    } else if (hits.length === 0 && (ex === undefined || ex.opaque.length === 0)) {
      // No hit is a proof only when the reachers are an upper bound; what answers an opaque part may grant anyone.
      verdicts.push({ result: 'holds', engine: 'exact', opaque: [] });
    } else {
      const b = await bounded(ir, { checks: [{ permission, allowed: true }], admit: holderAdmits(ir, [holder], 'only') }, options);
      verdicts.push(ex === undefined ? b : { ...b, opaque: mergeOpaque(opaqueOf(ir, ex), b.opaque) });
    }
  }
  return combine(verdicts, ir);
}

const ANYONE_LISTED = 'a listed holder is an anyone term the exact engine cannot decide; the bounded search rules a holder out by its tuples, and an anyone term reads none';

/** One of `selectors` selects an anyone term that reaches `permission`. */
const listsAnyone = (ir: PolicyIR, permission: Permission, selectors: readonly string[]): boolean =>
  reachers(ir, permission).some((r) => r.holder.kind === 'anyone' && selectors.some((s) => matchesHolder(s, r.holder)));

async function onlyVia(ir: PolicyIR, permission: Permission, holders: readonly string[], options: BoundedOptions): Promise<Verdict> {
  const exact = await exactOnlyVia(ir, permission, holders);
  if (exact.result !== 'unknown') return exact;
  if (listsAnyone(ir, permission, holders)) return { ...exact, message: `onlyVia(${permission}): ${ANYONE_LISTED}` };
  return orBounded(exact, ir, { checks: [{ permission, allowed: true }], admit: holderAdmits(ir, holders, 'without') }, options);
}

const acceptsAnyone = (edges: readonly Edge[]): boolean => edges.at(-1)?.to === ANYONE;

/** Both witnesses on one resource and one principal; `undefined` when their principals cannot be the same. */
function merged(type: TypeName, a: readonly Edge[], b: readonly Edge[]): Scenario | undefined {
  // An anyone path fits any principal, so the path that names one goes first and the other adopts its principal.
  const [first, second] = acceptsAnyone(a) && !acceptsAnyone(b) ? [b, a] : [a, b];
  const objects = new Objects();
  const x = instantiate(type, first, objects);
  // Its tuples name no principal, so nothing is renamed and the principal may be any object, the resource included.
  if (acceptsAnyone(second)) return { principal: x.principal, resource: x.resource, tuples: [...x.tuples, ...instantiate(type, second, objects, x.resource, x.principal).tuples] };
  const y = instantiate(type, second, objects, x.resource);
  const internal = y.tuples.some((t) => t.object.type === y.principal.type && t.object.id === y.principal.id) || (y.resource.type === y.principal.type && y.resource.id === y.principal.id);
  if (x.principal.type !== y.principal.type || internal) return undefined;
  const rename = (s: TupleSubjectRef): TupleSubjectRef => (s.type === y.principal.type && s.id === y.principal.id ? { ...s, id: x.principal.id } : s);
  return { principal: x.principal, resource: x.resource, tuples: [...x.tuples, ...y.tuples.map((t) => ({ ...t, subject: rename(t.subject) }))] };
}

/** One principal may be accepted by both: a type both admit, or an anyone term on one side while the other accepts someone. */
function typesMeet(x: AcceptedTypes, y: AcceptedTypes): boolean {
  const someone = (t: AcceptedTypes): boolean => t.anyone || t.types.size > 0;
  return [...x.types].some((t) => y.types.has(t)) || (x.anyone && someone(y)) || (y.anyone && someone(x));
}

/**
 * A check entering `state` may read a relation marked `companionsHold`, at any depth, where companions are not refused.
 * Every read counts: `explore` keeps one path per holder, and a longer one behind it may end on the marked relation.
 */
function companionsMayHold(ir: PolicyIR, m: RewriteAutomaton, state: string): boolean {
  return ir.principal.companions !== 'refuse' && m.readsFrom(state).some((r) => own(ir.types[r.type].relations, r.relation) && ir.types[r.type].relations[r.relation].companionsHold === true);
}

/** Both permissions have a path and either may read a marked relation: a companion may give a principal of another type both. */
function companionsMeet(ir: PolicyIR, m: RewriteAutomaton, sides: ReadonlyArray<{ state: string; accepted: readonly unknown[] }>): boolean {
  return sides.every((side) => side.accepted.length > 0) && sides.some((side) => companionsMayHold(ir, m, side.state));
}

/** Exact `separated` on the monotone fragment: two paths with one principal type give one principal both permissions. */
async function exactSeparated(ir: PolicyIR, a: Permission, b: Permission): Promise<Verdict> {
  const m = new RewriteAutomaton(ir);
  const [sa, sb] = [m.start(a), m.start(b)];
  if (sa === undefined || sb === undefined || ir.permissions[a].type !== ir.permissions[b].type) return { result: 'holds', engine: 'exact', opaque: opaqueOf(ir) };
  const [ea, eb] = [explore(m, sa), explore(m, sb)];
  const opaque = opaqueOf(ir, ea, eb);
  if (!ea.monotone || !eb.monotone) return { result: 'unknown', engine: 'exact', opaque };
  // `explore` keeps one path per holder, so the kept paths may miss a principal type both permissions admit.
  const meet = typesMeet(m.acceptedTypes(sa), m.acceptedTypes(sb));
  const companions = companionsMeet(ir, m, [
    { state: sa, accepted: ea.accepted },
    { state: sb, accepted: eb.accepted },
  ]);
  let undecided = false;
  for (const x of ea.accepted) {
    for (const y of eb.accepted) {
      const s = merged(ir.permissions[a].type, x.edges, y.edges);
      if (s === undefined) continue;
      const got = await outcome(ir, s, [a, b]);
      if (got[a] === 'allow' && got[b] === 'allow') return { result: 'violated', engine: 'exact', counterexample: { ...s, outcome: got }, opaque };
      undecided = true;
    }
  }
  return { result: undecided || meet || companions ? 'unknown' : 'holds', engine: 'exact', opaque };
}

/** The relations whose members are members, through subject sets at any depth, of a relation the selector names. */
function behindSelector(ir: PolicyIR, m: RewriteAutomaton, selector: string): Set<string> {
  const out = new Set<string>();
  for (const [type, def] of Object.entries(ir.types)) {
    for (const relation of Object.keys(def.relations)) if (namesRelation(ir, selector, type, relation)) for (const r of m.behind(type, relation)) out.add(stateKey(r.type, r.relation));
  }
  return out;
}

/** Does the tuple, whatever its subject, sit on the relation the selector names? */
const onRelation = (ir: PolicyIR, selector: string, t: WitnessTuple): boolean => namesRelation(ir, selector, t.object.type, t.relation);

/** Does a holder selector select the tuple? `public` and `public:<t>#<rel>` select wildcard tuples, every other form named ones, as `matchesHolder` reads them. */
function onHolder(ir: PolicyIR, selector: string, t: WitnessTuple): boolean {
  const wildcard = t.subject.id === '*';
  if (selector === 'public') return wildcard;
  if (selector.startsWith('public:')) return wildcard && selector === `public:${t.object.type}#${t.relation}`;
  return !wildcard && onRelation(ir, selector, t);
}

/**
 * `without`: no tuple on the listed holders (onlyVia, isolated's exceptions). `only`: every tuple naming the
 * principal, and every wildcard tuple, sits on the listed holders or behind a subject set on them (never).
 */
function holderAdmits(ir: PolicyIR, selectors: readonly string[], mode: 'without' | 'only'): (t: WitnessTuple, u: Universe) => boolean {
  const m = new RewriteAutomaton(ir);
  if (mode === 'without') {
    // Errs towards a counterexample: a subject set that may hold a wildcard is excused only with a public selector
    // for its relation, since excusing it would also excuse the public grant behind it.
    const wildcards = new Map<string, boolean>();
    const holdsWildcard = (set: string): boolean => {
      const known = wildcards.get(set);
      if (known !== undefined) return known;
      const found = m.readsFrom(set).some((r) => r.wildcard);
      wildcards.set(set, found);
      return found;
    };
    const publicBehind = (t: WitnessTuple): boolean =>
      t.subject.relation !== undefined && holdsWildcard(stateKey(t.subject.type, t.subject.relation)) && !selectors.some((s) => s === 'public' || s === `public:${t.object.type}#${t.relation}`);
    return (t) => publicBehind(t) || !selectors.some((s) => onHolder(ir, s, t));
  }
  const reach = selectors.map((selector) => {
    const held = selector.startsWith('public:') ? selector.slice('public:'.length) : selector;
    return { selector, held, behind: behindSelector(ir, m, held) };
  });
  const reads = new Map<string, StoredRead[]>();
  const readsOf = (set: string): StoredRead[] => {
    const known = reads.get(set);
    if (known !== undefined) return known;
    const found = m.readsFrom(set);
    reads.set(set, found);
    return found;
  };
  return (t, u) => {
    const wildcard = t.subject.id === '*';
    const at = stateKey(t.object.type, t.relation);
    const set = t.subject.relation;
    if (set !== undefined) {
      // A set behind the holder makes its members the holder's only on the holder's relation, unless the holder's
      // members are among the set's (a cycle of sets).
      const key = stateKey(t.subject.type, set);
      const outside = reach.every((r) => !r.behind.has(key) || readsOf(key).some((x) => namesRelation(ir, r.held, x.type, x.relation)));
      return outside || reach.some((r) => namesRelation(ir, r.held, t.object.type, t.relation) || r.behind.has(at));
    }
    const names = wildcard || namesPrincipal(u, t.subject);
    // Here a public tuple on a named relation, or a member behind a subject set on it, still serves that holder.
    return !names || reach.some((r) => onHolder(ir, r.selector, t) || onRelation(ir, r.selector, t) || (r.behind.has(at) && (wildcard || r.selector === r.held)));
  };
}

/** The `unmet` of an `isolated` search: `bounded` answers it as the message of a holds that searched nothing. */
const UNSEARCHED = 'nothing was searched';

/**
 * `isolated(type)`, bounded: two objects t1, t2 of `type`; the resource lies under t2 and not t1, and every tuple
 * naming the principal sits on an object under t1 and not t2. Any permission allowed then crosses the boundary.
 * A public grant names no principal, so it reaches every one wherever it sits and crosses unless `except` lists it.
 */
async function isolated(ir: PolicyIR, type: TypeName, except: readonly string[], options: BoundedOptions): Promise<Verdict> {
  if (!Object.prototype.hasOwnProperty.call(ir.types, type)) return { result: 'unknown', engine: 'bounded', opaque: opaqueOf(ir), message: `no type ${type}` };
  const without = holderAdmits(ir, except, 'without');
  const verdicts: Verdict[] = [];
  // Resource type to the permissions on it that were never searched, named once per type in the verdict's message.
  const unsearched = new Map<TypeName, string[]>();
  for (const permission of Object.keys(ir.permissions).sort()) {
    if (listsAnyone(ir, permission, except)) {
      verdicts.push({ result: 'unknown', engine: 'bounded', opaque: [], message: `isolated(${type}): ${ANYONE_LISTED}` });
      continue;
    }
    const { message, ...v } = await bounded(ir, { checks: [{ permission, allowed: true }], admit: without, extra: (e, u) => boundary(e, u, type), unmet: UNSEARCHED }, options);
    const resourceType = ir.permissions[permission].type;
    if (message === UNSEARCHED) unsearched.set(resourceType, [...(unsearched.get(resourceType) ?? []), permission]);
    verdicts.push(message === undefined || message === UNSEARCHED ? v : { ...v, message });
  }
  const verdict = combine(verdicts, ir);
  if (verdict.result !== 'holds' || unsearched.size === 0) return verdict;
  const notes = [...unsearched].map(([resourceType, permissions]) => `${permissions.join(', ')}: no ${resourceType} lies under ${type} up to k=${options.k ?? 3}, so nothing was searched`);
  return { ...verdict, message: notes.join('; ') };
}

/** The object of `type` the principal's grants sit under, and the one the resource lies under: a resource of `type` is its own. */
function sides(u: Universe, type: TypeName): [ObjectRef, ObjectRef] {
  // A companion appended after the k objects is never a side.
  const [first, second] = u.objects[type].slice(0, u.k);
  if (second === undefined) throw new Unsupported(`isolated(${type}) needs k >= 2`);
  if (u.resource.type !== type) return [first, second];
  return u.resource.id === first.id ? [second, u.resource] : [first, u.resource];
}

function boundary(e: Encoder, u: Universe, type: TypeName): Formula[] {
  const [t1, t2] = sides(u, type);
  const inside = (o: ObjectRef): Formula => and(e.under(o, t1), not(e.under(o, t2)));
  // A principal that is itself the resource is inside it: reaching itself crosses nothing.
  const out: Formula[] = [and(e.under(u.resource, t2), not(e.under(u.resource, t1))), not(e.under(u.principal, t2))];
  for (const [name, t] of [...e.tuples]) {
    if (t.subject.relation === undefined && namesPrincipal(u, t.subject)) out.push(or(not({ var: name }), inside(t.object)));
  }
  for (const c of u.companions ?? []) out.push(or(not({ var: `${COMPANION}${c.type}` }), not(e.under(c, t2))));
  return out;
}

export type VerifyCode = 'AZV001' | 'AZV002' | 'AZV003' | 'AZV004' | 'AZV005' | 'AZV006' | 'AZV007' | 'AZV010' | 'AZV090';

export interface VerifyDiagnostic {
  readonly code: VerifyCode;
  readonly severity: 'error' | 'warning' | 'info';
  readonly assertion: string;
  readonly message: string;
  readonly counterexample?: Counterexample;
}

export interface AssertionResult {
  readonly assertion: Assertion;
  readonly label: string;
  readonly verdict: Verdict;
  readonly diagnostics: VerifyDiagnostic[];
}

export interface VerifyOptions extends BoundedOptions {
  /** `AZV090` is an error instead of a warning (`--require-solver`). */
  readonly requireSolver?: boolean;
  /** `false`: only the set's own assertions, without {@link defaultAssertions}. */
  readonly defaults?: boolean;
}

/** What a ceiling does to a holding `implies`, unless the assertion already asked for narrowed principals. */
function ceilingNote(assertion: Assertion, v: Verdict, ir: PolicyIR): string | undefined {
  if (!ir.principal.ceiling || assertion.kind !== 'implies' || assertion.narrowed === true || assertion.a === assertion.b || v.result !== 'holds') return undefined;
  return `holds for principals without a ceiling: a ceiling whose permissions list ${assertion.a} and not ${assertion.b} denies ${assertion.b} where ${assertion.a} stays allowed (implies(a, b, { narrowed: true }) checks it)`;
}

type VerdictLine = [code: VerifyCode, severity: VerifyDiagnostic['severity'], message: string, counterexample?: Counterexample];

/** The one line every verdict gets. */
function verdictLine(v: Verdict, options: VerifyOptions): VerdictLine {
  if (v.result === 'violated') return ['AZV001', 'error', `violated (${v.engine === 'exact' ? 'exact' : `bounded k=${v.bound ?? '?'}`})`, v.counterexample];
  if (v.result === 'holds' && v.engine === 'exact') return ['AZV002', 'info', 'holds (exact)'];
  // A bounded holds is no proof: a counterexample with more than k objects of a type can still exist.
  if (v.result === 'holds') return ['AZV007', 'warning', `holds only up to k=${v.bound ?? '?'} (not proven)${v.message === undefined ? '' : `; ${v.message}`}`];
  if (v.code === 'AZV090') return ['AZV090', options.requireSolver === true ? 'error' : 'warning', `not verified: ${v.message ?? 'solver unavailable'}`];
  if (v.code !== undefined) return [v.code, 'error', v.message ?? 'names nothing of the policy'];
  return ['AZV003', 'warning', `not decided: ${v.message ?? 'outside both engines'}`];
}

function diagnose(assertion: Assertion, label: string, v: Verdict, ir: PolicyIR, options: VerifyOptions): VerifyDiagnostic[] {
  const out: VerifyDiagnostic[] = [];
  const on = (code: VerifyCode, severity: VerifyDiagnostic['severity'], message: string, counterexample?: Counterexample): number => out.push({ code, severity, assertion: label, message, ...(counterexample === undefined ? {} : { counterexample }) });
  on(...verdictLine(v, options));
  if (v.opaque.length > 0) on('AZV003', 'warning', `depends on opaque: ${v.opaque.map((o) => `${o.kind} '${o.name}'`).join(', ')}`);
  const note = ceilingNote(assertion, v, ir);
  if (note !== undefined) on('AZV004', 'info', note);
  return out;
}

/** Runs every assertion: the exact engine where it decides, the bounded engine elsewhere. */
export async function verifyAssertions(ir: PolicyIR, set: AssertionSet, options: VerifyOptions = {}): Promise<AssertionResult[]> {
  const out: AssertionResult[] = [];
  const assertions = options.defaults === false ? set.assertions : [...set.assertions, ...defaultAssertions(ir, set)];
  for (const assertion of assertions) {
    const label = describeAssertion(assertion);
    const verdict = await verifyAssertion(ir, assertion, options);
    out.push({ assertion, label, verdict, diagnostics: diagnose(assertion, label, verdict, ir, options) });
  }
  return out;
}
