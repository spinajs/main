import type { OpaqueRef, PolicyIR, TypeName } from '@spinajs/authz-ir';
import type { Permission } from '@spinajs/authz';

import { outcome } from '../witness.js';
import type { Scenario, WitnessTuple } from '../witness.js';
import { opaqueOf } from '../verdict.js';
import type { Counterexample, Verdict } from '../verdict.js';
import { Encoder } from './encode.js';
import type { EncodeOptions } from './encode.js';
import { Unsupported, and, not } from './formula.js';
import type { Formula } from './formula.js';
import { minimize } from './minimize.js';
import { universes } from './universe.js';
import type { Universe } from './universe.js';

/** What the bounded engine searches for: data on which each check gets the given answer. */
export interface BoundedQuery {
  readonly checks: ReadonlyArray<{ readonly permission: Permission; readonly allowed: boolean }>;
  /** Tuples the scenario may contain; the others are fixed absent. */
  readonly admit?: (t: WitnessTuple, u: Universe) => boolean;
  /** Further constraints over the encoding, built once the checks are encoded (`isolated`). */
  readonly extra?: (e: Encoder, u: Universe) => Formula[];
  /** The message of a `holds` where the `extra` constraints alone have no model in any universe: nothing was searched. */
  readonly unmet?: string;
}

export interface BoundedOptions {
  /** Objects per type (default 3). */
  readonly k?: number;
  /** Models the evaluator may reject before the query answers `unknown` (default 8). */
  readonly attempts?: number;
  /** The solver; default `z3-solver` when installed. */
  readonly solver?: () => Promise<SatSolver | undefined>;
}

/** A satisfying assignment: the boolean variables that hold and the value of every numeric variable. */
export interface SatModel {
  readonly holds: ReadonlySet<string>;
  readonly values: ReadonlyMap<string, number>;
}

/** The part of an SMT solver the bounded engine needs. */
export interface SatSolver {
  /** A model of `formulas` with `defs` as definitions, or `undefined` when unsatisfiable. */
  solve(defs: ReadonlyMap<string, Formula>, formulas: readonly Formula[]): Promise<SatModel | undefined>;
}

/** The `z3-solver` adapter, when the optional peer is installed (G8). Loaded only here, never by runtime code. */
async function loadZ3(): Promise<SatSolver | undefined> {
  const { z3Solver } = await import('./z3.js');
  return z3Solver();
}

/** Stops the solver's worker threads after the last bounded query, so the process can exit. */
export async function releaseSolver(): Promise<void> {
  const { releaseZ3 } = await import('./z3.js');
  await releaseZ3();
}

/** Why `universes` is empty; `holds` would claim a search that never ran. */
function nothingToSearch(ir: PolicyIR, resourceType: TypeName): string {
  if (Object.prototype.hasOwnProperty.call(ir.types, resourceType)) return 'no relation of the IR names a principal type, so there is no principal to search with';
  return `the IR declares no type ${resourceType}, so there is no resource to search on`;
}

/**
 * Searches every universe of `k` objects per type for a scenario that answers the query, re-running each model
 * through the reference evaluator before calling it a counterexample (G7). No model means `holds` up to `k`.
 */
export async function bounded(ir: PolicyIR, query: BoundedQuery, options: BoundedOptions = {}): Promise<Verdict> {
  const k = options.k ?? 3;
  const solver = await (options.solver ?? loadZ3)();
  if (solver === undefined) return { result: 'unknown', engine: 'bounded', bound: k, opaque: opaqueOf(ir), code: 'AZV090', message: 'z3-solver is not installed; non-monotone assertions are not verified' };
  const first = query.checks[0];
  if (first === undefined || !Object.prototype.hasOwnProperty.call(ir.permissions, first.permission)) return { result: 'unknown', engine: 'bounded', bound: k, opaque: opaqueOf(ir) };
  let opaque = opaqueOf(ir);
  const unproven: string[] = [];
  const vacuous: boolean[] = [];
  const resourceType = ir.permissions[first.permission].type;
  const searched = universes(ir, k, resourceType);
  if (searched.length === 0) return { result: 'unknown', engine: 'bounded', bound: k, opaque, message: nothingToSearch(ir, resourceType) };
  for (const u of searched) {
    let found: Found;
    try {
      found = await search(ir, query, u, solver, options.attempts ?? 8);
    } catch (e) {
      if (e instanceof Unsupported) return { result: 'unknown', engine: 'bounded', bound: k, opaque, message: e.message };
      throw e;
    }
    opaque = [...opaque, ...found.opaque.filter((o) => !opaque.some((x) => x.kind === o.kind && x.name === o.name))];
    if (found.result === 'gave-up') return { result: 'unknown', engine: 'bounded', bound: k, opaque, message: 'the reference evaluator rejected a model, so the search is not complete' };
    if (found.result !== undefined) return { result: 'violated', engine: 'bounded', bound: k, counterexample: found.result, opaque };
    unproven.push(...found.unproven);
    vacuous.push(found.vacuous === true);
  }
  return noCounterexample(query, k, opaque, unproven, vacuous.every(Boolean) ? query.unmet : undefined);
}

/** `holds` up to `k`, unless a permission that must be denied reads a path a request may lack; `unmet` names a search that never ran. */
function noCounterexample(query: BoundedQuery, k: number, opaque: OpaqueRef[], unproven: readonly string[], unmet: string | undefined): Verdict {
  if (unproven.length === 0) return { result: 'holds', engine: 'bounded', bound: k, opaque, ...(unmet === undefined ? {} : { message: unmet }) };
  const denied = query.checks.filter((c) => !c.allowed).map((c) => c.permission);
  return { result: 'unknown', engine: 'bounded', bound: k, opaque, message: `no counterexample up to k=${k}, which proves nothing here: ${denied.join(', ')} must be denied, and a request that lacks ${[...new Set(unproven)].sort().join(', ')} is not modelled` };
}

interface Found {
  readonly result: Counterexample | 'gave-up' | undefined;
  readonly opaque: OpaqueRef[];
  /** Context paths a request may lack, when the query needs a permission denied: without a counterexample they leave the query unproven. */
  readonly unproven: string[];
  /** The `extra` constraints alone have no model: the goal was never searched in this universe. */
  readonly vacuous?: boolean;
}

/**
 * The scenario with its principal under `id`; the resource and the tuples that name the principal follow. An object
 * of the principal's type that already has that id is another object and gets a new one: ids of other objects are
 * read by nothing but the tuples that name them.
 */
export function withPrincipalId(s: Scenario, id: string): Scenario {
  if (id === s.principal.id) return s;
  const { type, id: was } = s.principal;
  const taken = new Set([s.resource, ...s.tuples.flatMap((t) => [t.object, t.subject])].filter((o) => o.type === type).map((o) => o.id));
  let moved = `${id}~`;
  while (taken.has(moved)) moved = `${moved}~`;
  const named = <T extends { readonly type: string; readonly id: string }>(o: T): T => {
    if (o.type !== type) return o;
    if (o.id === was) return { ...o, id };
    return o.id === id ? { ...o, id: moved } : o;
  };
  const principal = named(s.principal);
  return { ...s, principal: s.principal.companions === undefined ? principal : { ...principal, companions: s.principal.companions.map(named) }, resource: named(s.resource), tuples: s.tuples.map((t) => ({ ...t, object: named(t.object), subject: named(t.subject) })) };
}

/**
 * The context paths that the permissions a query needs denied read. A request that lacks one of them can be denied
 * where every value allows, and no model says that; a missing path that only an allowed permission reads cannot
 * allow what a value would not. Encoded apart, so the order of the checks leaves the search's formulas as they are.
 */
function deniedReads(ir: PolicyIR, query: BoundedQuery, options: EncodeOptions, u: Universe): string[] {
  const denied = query.checks.filter((c) => !c.allowed);
  if (denied.length === 0) return [];
  const reads = new Encoder(ir, u, options);
  for (const c of denied) reads.check(c.permission);
  return reads.caveats.absentable();
}

/**
 * One universe. A model the evaluator rejects is blocked by its tuples, which may also block a context that would
 * have worked, so once a model was rejected an unsatisfiable answer no longer proves anything.
 */
async function search(ir: PolicyIR, query: BoundedQuery, u: Universe, solver: SatSolver, attempts: number): Promise<Found> {
  const options: EncodeOptions = { maxDepth: 8, ...(query.admit === undefined ? {} : { admit: (t: WitnessTuple) => query.admit!(t, u) }) };
  const encoder = new Encoder(ir, u, options);
  const goal = and(...query.checks.map((c) => (c.allowed ? encoder.check(c.permission) : not(encoder.check(c.permission)))));
  const extra = query.extra?.(encoder, u) ?? [];
  const formulas: Formula[] = [goal, ...extra, ...encoder.constraints()];
  const expected = Object.fromEntries(query.checks.map((c) => [c.permission, c.allowed]));
  const opaque = encoder.caveats.opaque;
  const unproven = deniedReads(ir, query, options, u);
  for (let i = 0; i < attempts; i++) {
    const model = await solver.solve(encoder.defs, formulas);
    if (model === undefined) {
      if (i > 0) return { result: 'gave-up', opaque, unproven };
      // No model may come from the assumptions alone, and then the goal was never searched.
      const vacuous = extra.length > 0 && (await solver.solve(encoder.defs, [...extra, ...encoder.constraints()])) === undefined;
      return { result: undefined, opaque, unproven, vacuous };
    }
    const tuples = [...encoder.tuples.entries()].filter(([name]) => model.holds.has(name));
    const context = encoder.caveats.context(model);
    const companions = encoder.companionsOf(model);
    const placed: Scenario = {
      principal: { type: u.principal.type, id: u.principal.id, ...(companions.length === 0 ? {} : { companions }) },
      ...(u.actor === undefined ? {} : { actor: { type: u.actor.type, id: encoder.caveats.actorId(model) ?? u.actor.id } }),
      resource: u.resource,
      tuples: tuples.map(([, t]) => t),
      ...(Object.keys(context).length === 0 ? {} : { context }),
    };
    const id = encoder.caveats.principalId(model);
    const scenario = id === undefined ? placed : withPrincipalId(placed, id);
    const got = await outcome(ir, scenario, Object.keys(expected));
    if (Object.entries(expected).every(([p, allowed]) => (got[p] === 'allow') === allowed)) {
      return { result: { ...(await minimize(ir, scenario, got)), outcome: got }, opaque, unproven };
    }
    const blocked = [...encoder.tuples.keys(), ...encoder.companionVariables()];
    formulas.push(not(and(...blocked.map((name): Formula => (model.holds.has(name) ? { var: name } : not({ var: name }))))));
  }
  return { result: 'gave-up', opaque, unproven };
}
