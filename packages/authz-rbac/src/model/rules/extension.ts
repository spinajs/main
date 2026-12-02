import { AuthzConfigError, BUILTIN_CONDITION_FUNCTIONS, CONDITION_UNKNOWN, DefaultConditionCompiler, FALSE, GLOBAL, TRUE, and, registeredFunctions, resourceKey } from '@spinajs/authz';
import type { AuthzContribution, CompiledCondition, Condition, DecisionRequest, EvaluationContext, ModelInitContext, ParsedCondition, PermissionRegistry, ResourceFilter, ResourceRef } from '@spinajs/authz';
import { compareStrings, toArray } from '@spinajs/util';

import type { RuleDef, RuleStore } from '../../contracts.js';
import type { RbacExtension, RbacExtensionFactory, RbacInput, RbacSources } from '../evaluate.js';
import type { GrantIndex } from '../grants.js';
import { compileLadders } from '../ladder/ladders.js';
import type { LadderIndex } from '../ladder/ladders.js';
import { isTypeLevel } from '../patterns.js';
import type { RoleGraph } from '../roles.js';
import { compileRule, ruleRefs } from './compile.js';
import type { CompiledRule } from './compile.js';
import { nodeOfType, principalSelects } from './steps.js';
import type { ActiveRule } from './steps.js';

type Maybe<T> = T | Promise<T>;

/** A rule store whose rules are in memory (ConfigRuleStore): checked at boot, read without IO. */
export interface SyncRuleStore extends RuleStore {
  all(): readonly RuleDef[];
  rulesOn(path: readonly ResourceRef[], at: Date): readonly RuleDef[];
}

export const isSyncRuleStore = (s: RuleStore | undefined): s is SyncRuleStore => typeof (s as Partial<SyncRuleStore> | undefined)?.rulesOn === 'function' && typeof (s as Partial<SyncRuleStore>).all === 'function';

/** The model's rule stores: at most one in memory (bound, checked at boot) and one other (read per path, as DB rules). */
export interface RuleStoreParts {
  readonly config?: SyncRuleStore;
  readonly db?: RuleStore;
}

/** @throws AuthzConfigError for two in-memory stores or two others (ConfigRuleStore and DbRuleStore) */
export function ruleStoreParts(rules: RuleStore | readonly RuleStore[] | undefined): RuleStoreParts {
  const list: readonly RuleStore[] = toArray(rules as RuleStore | RuleStore[]);
  const config = list.filter(isSyncRuleStore);
  const db = list.filter((s) => !isSyncRuleStore(s));
  if (config.length > 1 || db.length > 1) throw new AuthzConfigError(`rbac: the rule stores are one in memory and one other at most (ConfigRuleStore, DbRuleStore), not ${list.map((s) => s.name).join(', ')}`);
  return { ...(config[0] ? { config: config[0] } : {}), ...(db[0] ? { db: db[0] } : {}) };
}

/**
 * RBAC rules (steps 2, 3 and 8) from the model's rule stores: the in-memory part
 * (`config`) and the other part (`db`), both on every check. In-memory rules are checked when the
 * grants compile (boot rule 9) and give boot refs (boot rules 7 and 10); DB rules are read per path. Every
 * rule's request-level parts (`when`, `subjects` but rank, `resource`, refs) are decided while
 * gathering, so the steps stay synchronous.
 */
export class RulesExtension implements RbacExtension {
  private parser = new DefaultConditionCompiler(BUILTIN_CONDITION_FUNCTIONS);
  private registry?: PermissionRegistry;
  private readonly compiled = new WeakMap<RoleGraph, WeakMap<RuleDef, CompiledRule>>();
  private readonly boot = new WeakMap<RoleGraph, readonly CompiledRule[]>();

  readonly config?: SyncRuleStore;
  readonly db?: RuleStore;

  constructor(rules?: RuleStore | readonly RuleStore[]) {
    const parts = ruleStoreParts(rules);
    this.config = parts.config;
    this.db = parts.db;
  }

  async init(ctx: ModelInitContext): Promise<void> {
    this.registry = ctx.permissions;
    if (this.config || this.db) this.parser = new DefaultConditionCompiler(await registeredFunctions(ctx.container));
  }

  compile(graph: RoleGraph, grants: GrantIndex, registry: PermissionRegistry): void {
    this.registry = registry;
    this.bootRules(graph, grants);
  }

  contribute(graph: RoleGraph, grants: GrantIndex): AuthzContribution {
    const refs = this.bootRules(graph, grants).map(ruleRefs);
    return { permissionRefs: refs.flatMap((r) => r.permissionRefs), scopeRefs: refs.flatMap((r) => r.scopeRefs) };
  }

  gather(request: DecisionRequest, ctx: EvaluationContext, input: RbacInput, _sources: RbacSources): Partial<RbacInput> | Promise<Partial<RbacInput>> {
    const { config, db } = this;
    if (!config && !db) return {};
    const own = config ? config.rulesOn(input.path, input.now) : [];
    return db ? this.dbRulesOn(input.path, input.now, ctx).then((stored) => this.activate([...own, ...stored], request, ctx, input)) : this.activate(own, request, ctx, input);
  }

  /**
   * The DB part's rules on `path` at `at`: kept per path and time within a request (ctx.cache is per
   * request) once read, so a check, its list rows and summarize's probes share it. A read still in
   * flight is not shared: a check inside a savepoint that awaited a read another check issued on the
   * enclosing level would wait for a statement queued behind its own savepoint. A failed read is not kept.
   */
  async dbRulesOn(path: readonly ResourceRef[], at: Date, ctx: EvaluationContext): Promise<readonly RuleDef[]> {
    const db = this.db;
    if (!db) return [];
    const reads = dbRulesMemo(ctx.cache)?.reads(db);
    const key = `${at.getTime()}:${JSON.stringify(path.map(resourceKey))}`;
    const known = reads?.get(key);
    if (known) return known;
    const rules = await db.forPath(path, at);
    reads?.set(key, rules);
    return rules;
  }

  private bootRules(graph: RoleGraph, grants: GrantIndex): readonly CompiledRule[] {
    const config = this.config;
    if (!config) return [];
    let rules = this.boot.get(graph);
    if (!rules) {
      const ladders = compileLadders(graph, grants);
      rules = config.all().map((def) => this.rule(def, graph, ladders));
      this.boot.set(graph, rules);
    }
    return rules;
  }

  private rule(def: RuleDef, graph: RoleGraph, ladders: LadderIndex | undefined): CompiledRule {
    let byDef = this.compiled.get(graph);
    if (!byDef) this.compiled.set(graph, (byDef = new WeakMap()));
    let rule = byDef.get(def);
    if (!rule) {
      if (!this.registry) throw new Error('rbac: rules are compiled before the model init ran');
      rule = compileRule(def, graph, ladders, this.registry, (c, where) => this.parser.parse(c, where));
      byDef.set(def, rule);
    }
    return rule;
  }

  /**
   * The rules of `defs` that hold for this request, their request-level parts decided (the steps'
   * `input.rules`).
   * @throws Error with the reason `refuse` gives for a rule that can apply to this request
   */
  activate(defs: readonly RuleDef[], request: DecisionRequest, ctx: EvaluationContext, input: RbacInput, refuse?: (def: RuleDef) => string | undefined): Maybe<Partial<RbacInput>> {
    const typeLevel = isTypeLevel(request.resource);
    const type = request.resource.type;
    const onPath = new Set(input.path.map(resourceKey));
    const rowDependent: string[] = [];
    const now = input.now.getTime();
    // An invalid Date is live, so compileRule refuses it instead of the rule being skipped.
    const live = (def: RuleDef) => (!def.resourceTypes || def.resourceTypes.includes(type)) && (def.expiresAt == null || !(def.expiresAt.getTime() <= now));
    // The request-level selectors; a rule they leave out cannot touch this request.
    const selects = (def: RuleDef, rule: CompiledRule) => principalSelects(rule, request.principal, request.actor) && (def.kind !== 'threshold' || rule.permissions!.has(request.permission));
    if (typeLevel) {
      // A rule off the path reaches some rows only. Rules of a store that is not in memory cannot all be seen from [type, GLOBAL].
      if (this.db) rowDependent.push(dbRulesMarker(this.db.name));
      if (this.config) for (const def of this.config.all()) if (!onPath.has(resourceKey(def.scope)) && live(def) && selects(def, this.rule(def, input.roles, input.ladders))) rowDependent.push(def.id);
    }
    const pending: Maybe<ActiveRule | undefined>[] = [];
    let cacheable = true;
    const uncacheable = () => {
      cacheable = false;
    };
    const sorted = [...defs].sort((a, b) => compareStrings(a.id, b.id));
    for (const def of sorted) {
      if (!live(def)) continue;
      const rule = this.rule(def, input.roles, input.ladders);
      if (!selects(def, rule)) continue;
      const refused = refuse?.(def);
      if (refused !== undefined) throw new Error(refused);
      const types = readsScopeTypes(rule);
      if (typeLevel && (types.some((t) => t !== GLOBAL.type) || def.subjects?.rank || def.at !== undefined)) {
        rowDependent.push(def.id);
        continue;
      }
      const absent = types.find((t) => t !== GLOBAL.type && !nodeOfType(input.path, t));
      if (absent !== undefined) {
        // A check on $global has no node of any type: a rule about orgs says nothing there. Elsewhere the rule is undecided; its step fails only where the rule could act.
        if (request.resource.type === GLOBAL.type) continue;
        pending.push(Object.freeze({ rule, when: TRUE, resource: TRUE, indeterminate: `${rule.where}: it reads scope.${absent}.*, but ${resourceKey(request.resource)} has no ${absent} ancestor (B39: indeterminate)` }));
        continue;
      }
      pending.push(activeRule(rule, request, ctx, input, uncacheable));
    }
    const done = (list: readonly (ActiveRule | undefined)[]): Partial<RbacInput> => ({ rules: list.filter((a): a is ActiveRule => a !== undefined), rowDependentRules: rowDependent, ...(cacheable ? {} : { rulesCacheable: false }) });
    return pending.some((p) => p instanceof Promise) ? Promise.all(pending).then(done) : done(pending as (ActiveRule | undefined)[]);
  }
}

export const rulesExtension: RbacExtensionFactory = (opts) => new RulesExtension(opts.rules);

const DB_RULES_KEY = 'rbac:db-rules';

/** The settled DB rule reads of a request, keyed by store identity: two stores may share a name (a subclass keeps its parent's). */
class DbRulesMemo {
  private readonly byStore = new WeakMap<RuleStore, Map<string, readonly RuleDef[]>>();

  reads(store: RuleStore): Map<string, readonly RuleDef[]> {
    let reads = this.byStore.get(store);
    if (!reads) this.byStore.set(store, (reads = new Map()));
    return reads;
  }
}

function dbRulesMemo(cache: Map<string, unknown> | undefined): DbRulesMemo | undefined {
  if (!cache) return undefined;
  const found = cache.get(DB_RULES_KEY);
  if (found instanceof DbRulesMemo) return found;
  const memo = new DbRulesMemo();
  cache.set(DB_RULES_KEY, memo);
  return memo;
}

/** The row-dependent entry `activate` adds for a rule store it cannot read whole from a type-level path. */
export const dbRulesMarker = (store: string): string => `* (${store})`;
export const isDbRulesMarker = (id: string): boolean => id.startsWith('* (') && id.endsWith(')');

/** The scope types a rule's conditions and refs read. */
function readsScopeTypes(rule: CompiledRule): string[] {
  const types = new Set<string>();
  for (const c of [rule.when, rule.subjectsWhen, rule.resource]) for (const t of c?.facts.scopeTypes ?? []) types.add(t);
  for (const ref of [rule.def.maxRole, rule.def.minRole]) if (ref !== null && typeof ref === 'object' && ref.ref.startsWith('scope.')) types.add(ref.ref.split('.')[1]);
  return [...types];
}

/**
 * Kleene value of a compiled condition that names no resource field: CONDITION_UNKNOWN is UNKNOWN
 * (null). `undefined` when some part depends on the row.
 */
function kleeneConstant(f: ResourceFilter): boolean | null | undefined {
  switch (f.op) {
    case 'true':
      return true;
    case 'false':
      return false;
    case 'not': {
      const v = kleeneConstant(f.arg);
      return v === undefined || v === null ? v : !v;
    }
    case 'and':
    case 'or': {
      const values = f.args.map(kleeneConstant);
      if (values.includes(undefined)) return undefined;
      if (f.op === 'and') return values.includes(false) ? false : values.includes(null) ? null : true;
      return values.includes(true) ? true : values.includes(null) ? null : false;
    }
    case 'cmp':
      return f.field === CONDITION_UNKNOWN_FIELD ? null : undefined;
    default:
      return undefined;
  }
}

const CONDITION_UNKNOWN_FIELD = (CONDITION_UNKNOWN as Extract<ResourceFilter, { op: 'cmp' }>).field;

function activeRule(rule: CompiledRule, request: DecisionRequest, ctx: EvaluationContext, input: RbacInput, uncacheable: () => void): Maybe<ActiveRule | undefined> {
  const def = rule.def;
  const narrowing = def.kind !== 'threshold';
  /*
   * Conditions are three-valued: UNKNOWN never turns into access. A restrict or cap
   * whose condition is UNKNOWN applies, since it only narrows; a threshold keeps the condition in
   * its deny entry, where the engine binds UNKNOWN by polarity (it denies).
   */
  const condition = (p: ParsedCondition | undefined, raw: Condition | undefined): Maybe<ResourceFilter> => {
    if (!p || !raw) return TRUE;
    return compileCondition(p, raw, request, ctx).then((c) => {
      if (!c.cacheable) uncacheable();
      if (!narrowing) return c.filter;
      // compileRule refuses a narrowing condition over resource.*, so what reaches here is a constant.
      return kleeneConstant(c.filter) === false ? FALSE : TRUE;
    });
  };
  const conditions: Maybe<ResourceFilter>[] = [condition(rule.subjectsWhen, def.subjects?.when), condition(rule.when, def.when), condition(rule.resource, def.resource)];
  const withRefs = ([who, when, resource]: ResourceFilter[]): Maybe<ActiveRule | undefined> => {
    const holds = and(who, when);
    // A rule whose condition is a definite false cannot act, so its refs are not read and cannot make it indeterminate.
    if (holds.op === 'false') return undefined;
    const refs: Maybe<unknown>[] = [def.kind === 'cap' ? maxRank(rule, request, ctx, input, uncacheable) : undefined, def.kind === 'threshold' ? roleName(rule, def.minRole!, request, ctx, input, uncacheable) : undefined];
    const build = ([max, min]: unknown[]): ActiveRule | undefined => {
      if (resource.op === 'false') return undefined;
      return Object.freeze({ rule, when: holds, resource, ...(max !== undefined ? { maxRank: max as number | null } : {}), ...(min !== undefined ? { minRole: min as string } : {}) });
    };
    return refs.some((p) => p instanceof Promise) ? Promise.all(refs).then(build) : build(refs);
  };
  return conditions.some((p) => p instanceof Promise) ? Promise.all(conditions).then(withRefs) : withRefs(conditions as ResourceFilter[]);
}

export function compileCondition(p: ParsedCondition, raw: Condition, request: DecisionRequest, ctx: EvaluationContext): Promise<CompiledCondition> {
  const compiler = ctx.conditions as Partial<DefaultConditionCompiler>;
  if (typeof compiler.compileParsed === 'function') return compiler.compileParsed(p, request, ctx);
  return ctx.conditions.compile(raw, request, ctx) as Promise<CompiledCondition>;
}

function maxRank(rule: CompiledRule, request: DecisionRequest, ctx: EvaluationContext, input: RbacInput, uncacheable: () => void): Maybe<number | null> | undefined {
  const max = rule.def.maxRole;
  if (max === undefined) return undefined;
  if (max === null) return null;
  const rank = (name: unknown): number | null => {
    if (name === null) return null;
    const r = typeof name === 'string' && input.ladders?.ladderOf(name)?.name === rule.def.ladder ? input.ladders!.rankOf(name) : undefined;
    if (r === undefined) throw new Error(`${rule.where}: maxRole resolves to ${JSON.stringify(name)}, which is no role of ladder '${rule.def.ladder}'`);
    return r;
  };
  if (typeof max === 'string') return rank(max);
  const value = resolveRef(max.ref, rule, request, ctx, input, uncacheable);
  return value instanceof Promise ? value.then(rank) : rank(value);
}

function roleName(rule: CompiledRule, min: string | { readonly ref: string }, request: DecisionRequest, ctx: EvaluationContext, input: RbacInput, uncacheable: () => void): Maybe<string> {
  if (typeof min === 'string') return min;
  const check = (value: unknown): string => {
    if (typeof value !== 'string' || !input.ladders?.ladderOf(value)) throw new Error(`${rule.where}: minRole resolves to ${JSON.stringify(value)}, which is no ladder role`);
    return value;
  };
  const value = resolveRef(min.ref, rule, request, ctx, input, uncacheable);
  return value instanceof Promise ? value.then(check) : check(value);
}

/**
 * A `{ ref }` value: `scope.<type>.<path>` from the attributes of the nearest node of that type,
 * `principal.*`, `actor.*` or `env.*` from the request. A missing value is indeterminate. A
 * value the decision cache key does not hold makes the vote uncacheable.
 */
function resolveRef(ref: string, rule: CompiledRule, request: DecisionRequest, ctx: EvaluationContext, input: RbacInput, uncacheable: () => void): Maybe<unknown> {
  if (!cacheSafeRef(ref)) uncacheable();
  const [root, ...rest] = ref.split('.');
  const missing = (): never => {
    throw new Error(`${rule.where}: '${ref}' has no value (B39: indeterminate)`);
  };
  if (root === 'scope') {
    const [type, ...path] = rest;
    const node = nodeOfType(input.path, type) ?? missing();
    return ctx.attributes(node).then((attrs) => found(dig(attrs ?? missing(), path), missing));
  }
  const base = root === 'principal' ? request.principal : root === 'actor' ? request.actor ?? request.principal : { now: input.now, ...(request.env ?? {}) };
  return found(dig(base, rest), missing);
}

/**
 * The refs the engine's decision cache key holds (`cacheSafeRef` of `@spinajs/authz`, which the
 * package does not export), narrowed: scope attributes, attributes and the keyed scalars of the
 * principal or actor. Anything else (env, ceiling, authn) counts as unsafe.
 */
export function cacheSafeRef(ref: string): boolean {
  const [root, head, ...tail] = ref.split('.');
  if (root === 'scope') return true;
  if ((root !== 'principal' && root !== 'actor') || head === undefined) return false;
  if (head === 'attributes') return true;
  return tail.length === 0 && ['type', 'id', 'authenticated', 'source', 'delegation'].includes(head);
}

const MISSING = Symbol('missing');

const found = (value: unknown, missing: () => never): unknown => (value === MISSING || value === undefined ? missing() : value);

function dig(value: unknown, path: readonly string[]): unknown {
  let at: unknown = value;
  for (const key of path) {
    if (at === null || typeof at !== 'object' || !Object.prototype.hasOwnProperty.call(at, key)) return MISSING;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}
