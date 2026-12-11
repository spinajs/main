import type { Condition } from '@spinajs/authz';
import type { CaveatContext, CaveatParamType, OpaqueRef, PolicyIR, TypeName } from '@spinajs/authz-ir';

import { Unsupported, and, not, or } from './formula.js';
import type { Formula, Term } from './formula.js';

/** What a solver model says about the context variables. */
export interface ContextModel {
  readonly holds: ReadonlySet<string>;
  readonly values: ReadonlyMap<string, number>;
}

const ROOTS = new Set(['principal', 'actor', 'resource', 'env', 'scope']);
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
const COMPARISONS = new Set(['eq', 'ne', 'in', 'nin', 'lt', 'lte', 'gt', 'gte', 'null']);

/** Two constants compare at encode time: a type the universe fixes leaves no comparison behind. */
function compare(cmp: 'eq' | 'lt' | 'le', a: Term, b: Term): Formula {
  if (typeof a === 'number' && typeof b === 'number') return cmp === 'eq' ? a === b : cmp === 'lt' ? a < b : a <= b;
  return { cmp, a, b };
}

const ORDER: Record<string, (a: Term, b: Term) => Formula> = {
  eq: (a, b) => compare('eq', a, b),
  ne: (a, b) => not(compare('eq', a, b)),
  lt: (a, b) => compare('lt', a, b),
  lte: (a, b) => compare('le', a, b),
  gt: (a, b) => compare('lt', b, a),
  gte: (a, b) => compare('le', b, a),
};
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const refOf = (operand: unknown): string | undefined => (isRecord(operand) && typeof operand.ref === 'string' ? operand.ref : undefined);

/** The context variable of the principal's id. A model's value for it names the principal of the scenario; it is not a context value. */
export const PRINCIPAL_ID = 'c:principal.id';
/** The context variable of the actor's id in a universe with an actor; a model's value names that actor. */
export const ACTOR_ID = 'c:actor.id';
/** A free boolean per type a caveat's `principalTypes` lists: the principal has a companion of that type. */
const COMPANION = 'k:';

/**
 * Caveats as formulas over context variables (V2b): integer and real comparisons, string equality and `in` lists
 * (strings interned as integers, so string theory is not needed), booleans, timestamps as epoch milliseconds.
 * Pattern operators (`like`, `glob`, `wildcard`), `ipaddress` parameters and condition functions are uninterpreted:
 * free booleans recorded as opaque, which the evaluator re-run then decides.
 */
export class CaveatEncoder {
  /** Context variable (`c:<path>`) to its parameter type. */
  readonly params = new Map<string, CaveatParamType>();
  readonly opaque: OpaqueRef[] = [];
  private readonly strings = new Map<string, number>();
  private readonly memo = new Map<string, Formula>();
  private free = 0;
  private readonly companionTypes = new Set<TypeName>();
  /** The actor of the caveat being encoded: none for a tuple's caveat, which the engine reads with the principal as the actor. */
  private acts?: TypeName;

  /**
   * @param principalType - the type of the universe's principal
   * @param actorType - the type of the principal that acts apart from it; absent, the principal acts
   */
  constructor(
    private readonly ir: PolicyIR,
    private readonly principalType?: TypeName,
    private readonly actorType?: TypeName,
  ) {}

  /** The caveat holds for the request context; `tuple` marks a conditional tuple's caveat. */
  formula(name: string, tuple = false): Formula {
    const key = tuple && this.actorType !== undefined ? `tuple:${name}` : `caveat:${name}`;
    let f = this.memo.get(key);
    if (f === undefined) {
      const def = Object.prototype.hasOwnProperty.call(this.ir.caveats, name) ? this.ir.caveats[name] : undefined;
      if (def === undefined) throw new Unsupported(`caveat ${name} is not defined`);
      this.acts = tuple ? undefined : this.actorType;
      f = and(this.targets(def.principalTypes), this.condition(def.expr, def.params));
      this.memo.set(key, f);
    }
    return f;
  }

  /** The request context a model stands for: every parameter a caveat read, at the model's value. */
  context(model: ContextModel): CaveatContext {
    const out: Record<string, unknown> = {};
    for (const [name, type] of this.params) {
      if (name === PRINCIPAL_ID || name === ACTOR_ID) continue;
      const n = model.values.get(name) ?? 0;
      const value = type === 'bool' ? model.holds.has(name) : type === 'string' ? this.text(n) : type === 'timestamp' ? new Date(n).toISOString() : n;
      set(out, name.slice(2).split('.'), value);
    }
    return out;
  }

  /** The id a model gives the principal when a caveat reads `principal.id`, named as `context` names any other string of that value. */
  principalId(model: ContextModel): string | undefined {
    return this.params.has(PRINCIPAL_ID) ? this.text(model.values.get(PRINCIPAL_ID) ?? 0) : undefined;
  }

  /** The id a model gives the actor when a caveat reads `actor.id` in a universe with an actor. */
  actorId(model: ContextModel): string | undefined {
    return this.params.has(ACTOR_ID) ? this.text(model.values.get(ACTOR_ID) ?? 0) : undefined;
  }

  /** The companions a model gives the principal: one per listed type whose variable holds. */
  companionsOf(model: ContextModel): Array<{ type: string; id: string }> {
    return [...this.companionTypes].sort().filter((type) => model.holds.has(`${COMPANION}${type}`)).map((type) => ({ type, id: `${type}~companion` }));
  }

  /** The companion variables the caveats read, for the clause that blocks a rejected model. */
  companionVariables(): string[] {
    return [...this.companionTypes].sort().map((type) => `${COMPANION}${type}`);
  }

  /** The context paths the caveats read that a request may lack. The encoding gives each a value, so it never searches a request without one. */
  absentable(): string[] {
    return [...this.params.keys()].filter((name) => name !== PRINCIPAL_ID && name !== ACTOR_ID).map((name) => name.slice(2)).sort();
  }

  /** The string a code stands for: its literal, or a name no literal of the policy has. */
  private text(n: number): string {
    for (const [literal, code] of this.strings) if (code === n) return literal;
    let name = `~${n}`;
    while (this.strings.has(name)) name = `~${name}`;
    return name;
  }

  private condition(c: Condition, params: Readonly<Record<string, CaveatParamType>>): Formula {
    const n = c as { readonly all?: readonly Condition[]; readonly any?: readonly Condition[]; readonly not?: Condition; readonly fn?: unknown; readonly attr?: unknown };
    if (typeof n.attr === 'string') return this.attribute(n.attr, c, params);
    if (n.all !== undefined) return and(...n.all.map((x) => this.condition(x, params)));
    if (n.any !== undefined) return or(...n.any.map((x) => this.condition(x, params)));
    if (n.not !== undefined) return not(this.condition(n.not, params));
    if (typeof n.fn === 'string') return this.uninterpreted('condition-function', n.fn);
    throw new Unsupported(`condition ${JSON.stringify(c)} has no known shape`);
  }

  private attribute(attr: string, c: Readonly<Record<string, unknown>>, params: Readonly<Record<string, CaveatParamType>>): Formula {
    const op = Object.keys(c).find((k) => k !== 'attr');
    if (op === undefined) throw new Unsupported(`condition on ${attr} has no operator`);
    if (!COMPARISONS.has(op)) return this.uninterpreted('condition-function', `${attr} ${op}`);
    const type = params[attr] ?? infer(c[op]);
    if (type === 'ipaddress') return this.uninterpreted('condition-function', `${attr} ${op}`);
    return this.comparison(attr, type, op, c[op], params);
  }

  private comparison(attr: string, type: CaveatParamType, op: string, operand: unknown, params: Readonly<Record<string, CaveatParamType>>): Formula {
    const ref = refOf(operand);
    this.modelled(attr);
    if (ref !== undefined) this.referenced(attr, ref);
    // A missing attribute is null for the evaluator and the engine; a constant here proves `never` for a permission denied on archived rows only.
    if (op === 'null') throw new Unsupported(`a null test on ${attr} is not modelled: the encoding gives every attribute a value`);
    if (type === 'bool') return this.boolean(attr, op, operand);
    if (type === 'list<string>') throw new Unsupported(`list parameter ${attr}`);
    const left = this.number(attr, type);
    if (op === 'in' || op === 'nin') {
      if (!Array.isArray(operand)) throw new Unsupported(`${op} on ${attr} needs a list`);
      const any = or(...operand.map((x) => compare('eq', left, this.literal(x, type))));
      return op === 'in' ? any : not(any);
    }
    if (type === 'string' && op !== 'eq' && op !== 'ne') throw new Unsupported(`${op} on string ${attr}`);
    const right = ref === undefined ? this.literal(operand, type) : this.number(ref, params[ref] ?? type);
    return ORDER[op](left, right);
  }

  private referenced(attr: string, ref: string): void {
    this.modelled(ref);
    // The universes hold only the principal and actor types a caveat names as literals: a type matched through a reference would never be searched.
    for (const path of ['principal.type', 'actor.type']) {
      if (attr === path || ref === path) throw new Unsupported(`${path} compared with ${attr === path ? ref : attr} is not modelled: the search covers the ${path.split('.')[0]} types a caveat names as literals`);
    }
  }

  private boolean(attr: string, op: string, operand: unknown): Formula {
    if (typeof operand !== 'boolean' || (op !== 'eq' && op !== 'ne')) throw new Unsupported(`${op} on boolean ${attr}`);
    const v = { var: this.declare(this.acting(attr), 'bool') };
    return operand === (op === 'eq') ? v : not(v);
  }

  /** A caveat's `principalTypes`, as the engine's `targetsPrincipal`: the principal's own type, or a companion's unless the domain refuses them. */
  private targets(types: readonly string[] | undefined): Formula {
    if (types === undefined) return true;
    if (this.principalType === undefined) throw new Unsupported('principalTypes are read outside a universe');
    if (this.ir.principal.companions === 'refuse') return types.includes(this.principalType);
    for (const t of types) this.companionTypes.add(t);
    return or(types.includes(this.principalType), ...types.map((t): Formula => ({ var: `${COMPANION}${t}` })));
  }

  /** `actor.*` is the principal's own where no other principal acts, as the engine reads `req.actor ?? req.principal`. */
  private acting(path: string): string {
    return this.acts === undefined && path.startsWith('actor.') ? `principal.${path.slice('actor.'.length)}` : path;
  }

  /** Refuses what the reference evaluator cannot confirm against the engine: `principal.type` where a policy's principalTypes may match a companion. */
  private modelled(path: string): void {
    if (path === 'principal.type' && this.ir.principal.companions !== 'refuse') throw new Unsupported("principal.type is not modelled: the ABAC engine also matches a policy's principalTypes against the principal's companions, which the reference evaluator does not have");
  }

  private number(path: string, type: CaveatParamType): Term {
    const read = this.acting(path);
    if (read === 'principal.type') return this.typeOf(read, type, this.principalType);
    if (read === 'actor.type') return this.typeOf(read, type, this.acts);
    if ((read === 'principal.id' || read === 'actor.id') && type !== 'string') throw new Unsupported(`${read} compared as ${type}`);
    return { num: this.declare(read, type), real: type === 'double' };
  }

  /** A principal's type is fixed by the universe, never a solver variable. */
  private typeOf(path: string, type: CaveatParamType, value: TypeName | undefined): Term {
    if (type !== 'string') throw new Unsupported(`${path} compared as ${type}`);
    if (value === undefined) throw new Unsupported(`${path} is read outside a universe`);
    return this.literal(value, 'string');
  }

  /** Registers a context variable; only `principal.*`, `actor.*`, `resource.*`, `env.*` and `scope.*` reach a request. */
  private declare(path: string, type: CaveatParamType): string {
    const root = path.split('.')[0];
    if (!ROOTS.has(root) || path.split('.').some((s) => UNSAFE.has(s))) throw new Unsupported(`attribute ${path} is not a context path`);
    const name = `c:${path}`;
    this.params.set(name, type);
    return name;
  }

  private literal(v: unknown, type: CaveatParamType): Term {
    if (type === 'string') {
      if (typeof v !== 'string') throw new Unsupported(`string parameter compared with ${typeof v}`);
      if (!this.strings.has(v)) this.strings.set(v, this.strings.size + 1);
      return this.strings.get(v)!;
    }
    if (type === 'timestamp' && typeof v === 'string' && !Number.isNaN(Date.parse(v))) return Date.parse(v);
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    throw new Unsupported(`${type} parameter compared with ${JSON.stringify(v)}`);
  }

  private uninterpreted(kind: OpaqueRef['kind'], name: string): Formula {
    if (!this.opaque.some((o) => o.kind === kind && o.name === name)) this.opaque.push({ kind, name });
    return { var: `u:${++this.free}` };
  }
}

function infer(v: unknown): CaveatParamType {
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'double';
  if (Array.isArray(v)) return v.every((x) => typeof x === 'number') ? 'int' : 'string';
  return 'string';
}

function set(out: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let at = out;
  for (const s of path.slice(0, -1)) {
    if (!isRecord(at[s])) at[s] = {};
    at = at[s] as Record<string, unknown>;
  }
  at[path[path.length - 1]] = value;
}
