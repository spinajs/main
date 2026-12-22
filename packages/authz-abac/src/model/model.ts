import { createHash } from 'node:crypto';
import { AUTHZ_CONNECTION, AuthorizationModel, AuthzConfigError, AuthzContributor, BUILTIN_CONDITION_FUNCTIONS, ConditionFunction, DefaultConditionCompiler, compareDenyReasons, engineLog, FALSE, GLOBAL, TRUE, and, or, registeredFunctions, subtractFieldGlobs, unionFieldGlobs } from '@spinajs/authz';
import type { AuthzContribution, CompiledCondition, ConditionPath, DecisionRequest, DenyReason, EvaluationContext, FieldSet, IRCompileContext, ListPlanRequest, ListSupport, ModelCapabilities, ModelListPlan, ModelInitContext, ModelSummary, ParsedCondition, PermissionDef, PermissionRegistry, Principal, ResourceFilter, ResourceRef, ResourceType, Vote } from '@spinajs/authz';
import type { IRFragment } from '@spinajs/authz-ir';
import { Injectable, PerChildInstance } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { Policy } from '../contracts.js';

import { PolicyStore } from '../contracts.js';
import { notListFilterable, rowDependence } from './list.js';
import { PolicyIndex, loadPolicy, scopeFilter, targets, targetsPrincipal } from './policies.js';
import type { LoadedPolicy } from './policies.js';
import { ABAC_DEFAULT_STORES, ABAC_STORE_NAMES, DEFAULT_POLICIES_CHECK_SECONDS } from './schema.js';
import { AbacContributor } from './contributor.js';
import { ConfigPolicyStore } from './stores/config.js';
import { abacToIR } from '../ir.js';
import { DbPolicyStore } from './stores/db.js';

export interface AbacModelOptions {
  /** Default 'abac'; the model reads `authz.<name>.*`. */
  readonly name?: string;
  /**
   * Default: the stores named in `authz.<name>.stores` (design §8.3; 'ConfigPolicyStore' over
   * `authz.<name>.policies`, 'DbPolicyStore' on the ORM connection alias `authz`), and without that
   * key a ConfigPolicyStore.
   */
  readonly stores?: readonly PolicyStore[];
  /** Functions a policy condition may call, for the checks at load; default every ConditionFunction the domain's container sees (the built-ins included). */
  readonly functions?: readonly ConditionFunction[];
  /** After a failed reload, the first retry waits this long (default 1000 ms), doubling up to 60 s. */
  readonly retryMs?: number;
}

const MAX_RETRY_MS = 60_000;
// A longer delay makes setInterval fire after 1 ms.
const MAX_TIMER_MS = 2_147_483_647;
/** CZ1-D9 = C (a proposal): this many store checks in a row that cannot read a version reload the stores. */
const UNREADABLE_CHECKS_BEFORE_RELOAD = 2;

type VersionsRead = { readonly versions: string } | { readonly failure: string };

/** The class (and code) of a store error, never its message: a parse error can quote a policy row. */
function errorKind(e: unknown): string {
  if (!(e instanceof Error)) return typeof e;
  return 'code' in e && typeof e.code === 'string' ? `${e.name} ${e.code}` : e.name;
}

/** A policy whose scope or expiry `abacToIR` compiles to an opaque term named by the policy id alone, so no analysis sees a change of either. */
const hidden = (p: LoadedPolicy): boolean => p.expiresAt !== undefined || (p.policy.scope !== undefined && !(p.policy.scope.type === GLOBAL.type && p.policy.scope.id === undefined));

const RESIDUALS = Object.freeze(['true', 'false', 'and', 'or', 'not', 'cmp', 'under'] as const);

interface Entry {
  readonly p: LoadedPolicy;
  readonly when: ResourceFilter;
  readonly needsSubject: boolean;
}

/** One read of the stores, parsed; nothing of the model changes until it is adopted. */
class PolicySnapshot {
  private built: PolicyIndex | undefined;

  constructor(
    readonly loaded: readonly LoadedPolicy[],
    /** The store each loaded policy id came from (`validate`). */
    readonly storeOf: ReadonlyMap<string, string>,
    readonly versions: string,
    /** The stores' own versions, read before this snapshot (the store check compares them); undefined when not read. */
    readonly storeVersions?: string,
  ) {}

  index(registry: PermissionRegistry): PolicyIndex {
    this.built ??= new PolicyIndex(this.loaded, registry);
    return this.built;
  }
}

/**
 * ABAC (design §6.2): permit and deny policies from policy stores, targeted by permission glob,
 * resource type, principal type (the principal or a companion), actor type and scope, with core
 * conditions (§5.9). `permitWhen` is the OR of the permit policies that apply, `denyWhen` the OR
 * of the deny policies, one `denies` entry each with its reason and priority (default 500).
 * Registered under AuthorizationModel as `AbacModel`: a domain whose `authz.models` lists it gets its own instance.
 * Its init registers its AbacContributor in the domain's container, whoever built it.
 */
@PerChildInstance()
@Injectable(AuthorizationModel)
export class AbacModel extends AuthorizationModel {
  readonly name: string;
  private parser: DefaultConditionCompiler;
  private readonly functions: readonly ConditionFunction[] | undefined;
  private stores: readonly PolicyStore[] | undefined;
  private generation = 0;
  private registry: PermissionRegistry | undefined;
  private policies = new PolicySnapshot([], new Map(), '');
  /** The generation the loaded policies are current for; behind `generation` means a load is due. */
  private loadedGeneration = 0;
  /** The background load of an invalidation or a retry. Checks outside a transaction await it; a check inside one reads for itself. */
  private reload: Promise<void> | undefined;
  /** The last load failed; routing falls back to the last good index until one succeeds. */
  private failed = false;
  private readonly retryMs: number;
  private retryDelay: number;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private checkMs = 0;
  private checkTimer: ReturnType<typeof setInterval> | undefined;
  private checking = false;
  /** Store checks in a row that could not read a version. */
  private failedChecks = 0;
  /** Set from the first check that cannot read the versions to the next one that can: one warning per outage. */
  private versionsUnreadable = false;
  private readonly log = engineLog('authz-abac');

  constructor(options: AbacModelOptions = {}) {
    super();
    this.name = options.name ?? 'abac';
    this.functions = options.functions;
    this.parser = new DefaultConditionCompiler(options.functions ?? BUILTIN_CONDITION_FUNCTIONS);
    this.stores = options.stores;
    this.retryMs = options.retryMs ?? 1000;
    if (!Number.isFinite(this.retryMs) || this.retryMs <= 0) throw new AuthzConfigError(`${this.name}: retryMs must be a positive number of milliseconds`);
    this.retryDelay = this.retryMs;
  }

  /**
   * `sync: 'always'` while every loaded policy is unconditional and every store is static (config);
   * compiling a condition is async, so a model with conditions or a DB store says 'never'.
   */
  get capabilities(): ModelCapabilities {
    const sync = this.registry !== undefined && (this.stores ?? []).every((s) => s instanceof ConfigPolicyStore) && this.policies.loaded.every((p) => !p.when && !p.policy.scope) ? 'always' : 'never';
    return { effects: ['permit', 'deny'], residuals: RESIDUALS, sync, fields: true, needsSubject: true };
  }

  async init(ctx: ModelInitContext): Promise<void> {
    // The host initialises a model it released again when a later domain lists it: start as a new instance. `generation`
    // is kept, so version() never repeats an older value; adopting the read below resets the reload's failure and backoff.
    this.disposed = false;
    this.versionsUnreadable = false;
    this.failedChecks = 0;
    refuseConnectionKey(this.name, ctx);
    ctx.container.register(() => new AbacContributor(this)).as(AuthzContributor);
    this.registry = ctx.permissions;
    if (!this.functions) this.parser = new DefaultConditionCompiler(await registeredFunctions(ctx.container));
    this.stores ??= storesFromConfig(this.name, ctx);
    this.checkMs = policiesCheckMs(this.name, ctx);
    // DbPolicyStore is built with `new`, so it cannot inject the Orm that binds its records.
    if (this.stores.some((s) => s instanceof DbPolicyStore)) await ctx.container.resolve(Orm);
    // The registry is complete only after every model's init, so the index waits for the first applies().
    const generation = this.generation;
    const snapshot = await this.readLabelled(false);
    // As startLoad's guard: a reload an invalidation during this init started, or a later init, may have landed meanwhile.
    if (generation >= this.loadedGeneration) this.adopt(snapshot, generation);
    this.startChecks();
  }

  /**
   * This model's part of the policy IR, from the policies loaded last. With `ctx.stored` 'opaque' only config
   * policies are compiled and every other store is a placeholder term. @throws AuthzConfigError before `init`
   */
  toIR(ctx: IRCompileContext): IRFragment {
    const registry = this.registry ?? ctx.permissions;
    if (registry === undefined) throw new AuthzConfigError(`${this.name}: toIR needs the permission registry; call it after init`);
    const { loaded, storeOf } = this.policies;
    if (ctx.stored !== 'opaque') return abacToIR(this.withPending(ctx.pending), registry, { model: this.name });
    if (ctx.pending !== undefined) throw new AuthzConfigError(`${this.name}: pending commands need stored: 'include'; a stored-policy placeholder cannot absorb them`);
    const stored = new Set((this.stores ?? []).filter((s) => !(s instanceof ConfigPolicyStore)).map((s) => s.name));
    const config = loaded.filter((p) => !stored.has(storeOf.get(p.policy.id) ?? ''));
    return abacToIR(config, registry, { model: this.name, storedStores: [...stored].sort() });
  }

  /**
   * The loaded policies after the pending commands that change them, in batch order: policy.put (loaded as `validate`
   * loads it), policy.delete, and scope.forget, which deletes what AbacScopeForgetter deletes: the policies of the
   * writable stores whose scope is exactly the node.
   */
  private withPending(pending: IRCompileContext['pending']): readonly LoadedPolicy[] {
    const { loaded, storeOf } = this.policies;
    if (pending === undefined) return loaded;
    const writable = new Set((this.stores ?? []).filter((s) => !(s instanceof ConfigPolicyStore)).map((s) => s.name));
    // Ids an earlier command of the batch put: they are in the writable store by the time a later one runs.
    const put = new Set<string>();
    let out: readonly LoadedPolicy[] = loaded;
    for (const c of pending.commands) {
      let touched: readonly LoadedPolicy[];
      if (c.kind === 'policy.put' || c.kind === 'policy.delete') {
        const id = c.kind === 'policy.put' ? c.policy.id : c.id;
        const added = c.kind === 'policy.put' ? [loadPolicy({ ...c.policy, source: 'db' }, 0, { source: 'db' }, (cond, where) => this.parser.parse(cond, where))] : [];
        touched = [...out.filter((p) => p.policy.id === id), ...added];
        out = [...out.filter((p) => p.policy.id !== id), ...added];
        if (added.length > 0) put.add(id);
        else put.delete(id);
      } else if (c.kind === 'scope.forget' && writable.size > 0) {
        const node = c.scope;
        const gone = out.filter((p) => (put.has(p.policy.id) || writable.has(storeOf.get(p.policy.id) ?? '')) && typeof node.id === 'string' && p.policy.scope?.type === node.type && p.policy.scope.id === node.id);
        touched = gone;
        out = out.filter((p) => !gone.includes(p));
      } else continue;
      // Applied also when a forget finds nothing here: this node's copy may be behind, and an applied command makes the guard read the committed policies.
      pending.applied(c);
      if (touched.some(hidden)) pending.unchecked(c, 'policy scope and expiry');
    }
    return out;
  }

  /** Re-reads the stores, so `toIR` compiles what is committed now; rejects when the load fails. */
  async refresh(): Promise<void> {
    // A read inside an ORM transaction may see rows it then rolls back, so it is never adopted.
    if (this.knownInside()) throw new AuthzConfigError(`${this.name}: refresh() inside an ORM transaction cannot read committed policies; judge the admin batch outside one`);
    this.invalidate(['policy']);
    await this.upTo(this.generation);
  }

  /**
   * Static routing; the first call builds the index, so an unregistered permission fails the boot
   * (B02). While a load is due every pair routes here, so a new policy on a pair this model did
   * not route yet applies at once: `evaluate` waits for the load. After a failed load the last good
   * index routes, so only this model's pairs are indeterminate while its store is down.
   */
  applies(permission: PermissionDef, type: ResourceType): boolean {
    if (this.due()) return true;
    return this.index().candidates(permission.name, type).length > 0;
  }

  /** Design §7 for this model: every policy that can match the permission on the type is decided without the row. */
  listSupport(permission: PermissionDef, type: ResourceType): ListSupport {
    for (const p of this.index().candidates(permission.name, type)) {
      const why = rowDependence(p);
      if (why !== undefined) return Object.freeze({ reason: notListFilterable(p, why, permission.name, type) });
    }
    return true;
  }

  /**
   * The list permission and type a policy about to be stored would make non-filterable (policy.put's
   * ListSupportGuard), or undefined. Loads it as `validate` does, so a malformed policy throws the same way.
   */
  listProblem(policy: Omit<Policy, 'source'>, source = 'db'): string | undefined {
    if (!this.registry) throw new AuthzConfigError(`${this.name}: the model is used before init`);
    const p = loadPolicy({ ...policy, source }, 0, { source }, (c, where) => this.parser.parse(c, where));
    const why = rowDependence(p);
    if (why === undefined) return undefined;
    const index = new PolicyIndex([p], this.registry);
    for (const name of [...index.permissions()].sort()) {
      const def = this.registry.get(name);
      if (!def?.list) continue;
      const type = def.types.find((t) => index.candidates(name, t).length > 0);
      if (type !== undefined) return notListFilterable(p, why, name, type);
    }
    return undefined;
  }

  /**
   * Design §6.2 for ABAC: every candidate policy is decided now for the principal, actor and env of
   * the request (overview decision 8), so the plan is deny-all, all or abstain and never holds terms.
   */
  async listPlan(req: ListPlanRequest, ctx: EvaluationContext): Promise<ModelListPlan> {
    const index = this.index(await this.current());
    const permission = req.permission.name;
    const request: DecisionRequest = { principal: req.principal, ...(req.actor ? { actor: req.actor } : {}), permission, resource: { type: req.type }, env: req.env ?? { now: ctx.now } };
    const held: LoadedPolicy[] = [];
    for (const p of index.candidates(permission, req.type)) {
      if (!targets(p, request, ctx.now)) continue;
      const why = rowDependence(p);
      if (why !== undefined) throw new Error(notListFilterable(p, why, permission, req.type));
      if (!p.when) {
        held.push(p);
        continue;
      }
      const c = await this.compile(p, request, ctx);
      if (c.filter.op === 'true') held.push(p);
      else if (c.filter.op !== 'false') throw new Error(`${p.where}: its condition is not decided before the query (${JSON.stringify(c.filter)})`);
    }
    const denies = held.filter((p) => p.policy.effect === 'deny').map((p) => reasonOf({ p, when: TRUE, needsSubject: false }));
    if (denies.length > 0) return Object.freeze({ kind: 'deny-all', reason: Object.freeze(denies.sort(compareDenyReasons)[0]) });
    if (!held.some((p) => p.policy.effect === 'permit')) return Object.freeze({ kind: 'abstain' });
    const expiries = held.flatMap((p) => (p.expiresAt ? [p.expiresAt.getTime()] : []));
    return Object.freeze({ kind: 'all', ...(expiries.length > 0 ? { validUntil: new Date(Math.min(...expiries)) } : {}) });
  }

  /**
   * The loaded policies' hash, the generation of invalidations, and whether a load is due: it moves
   * at an invalidation and again when the load lands or fails, so the host recompiles the routes
   * each time, also when the load brought the same data.
   */
  version(): string {
    return `${this.policies.versions}#${this.generation}${this.due() ? '~' : ''}`;
  }

  private due(): boolean {
    return this.loadedGeneration < this.generation && !this.failed;
  }

  /**
   * A change of policy data (`policy`, `policy:<id>`, `model:<name>`, or the host's catch-all `*`)
   * starts a reload of the stores, or inside a transaction leaves it to the next check outside one; requests
   * outside a transaction wait for it, one inside a transaction reads the stores itself. Config stores never
   * change, so a model with nothing else ignores them.
   */
  invalidate(tags: readonly string[]): void {
    if (this.disposed || !this.registry || (this.stores ?? []).every((s) => s instanceof ConfigPolicyStore)) return;
    if (!tags.some((t) => t === '*' || t === 'policy' || t.startsWith('policy:') || t === `model:${this.name}`)) return;
    this.changed();
  }

  private changed(): void {
    this.generation++;
    this.failed = false;
    // Inside a transaction a load would read that transaction (rows it may roll back, an older snapshot); the next check outside one starts it.
    if (!this.reload && !this.knownInside()) this.startLoad();
  }

  /** A store says a read now would run inside an ORM transaction; a store that does not say keeps the background load. */
  private knownInside(): boolean {
    return (this.stores ?? []).some((s) => s.inTransaction?.() === true);
  }

  async preload(): Promise<void> {
    await this.current();
  }

  evaluate(req: DecisionRequest, ctx: EvaluationContext): Vote | Promise<Vote> {
    const policies = this.current();
    if (policies instanceof Promise) return policies.then((p) => this.evaluateNow(req, ctx, p));
    return this.evaluateNow(req, ctx, policies);
  }

  private evaluateNow(req: DecisionRequest, ctx: EvaluationContext, policies: PolicySnapshot): Vote | Promise<Vote> {
    const now = ctx.now;
    const live = this.index(policies)
      .candidates(req.permission, req.resource.type)
      .filter((p) => targets(p, req, now));
    if (live.length === 0) return this.vote([], true);
    const byId = req.resource.id !== undefined && req.resource.id !== null;
    // GLOBAL is a node with no rows below it to filter: its path is itself.
    const root = !byId && req.resource.type === GLOBAL.type ? [GLOBAL] : undefined;
    const scoped = live.some((p) => p.policy.scope && !(p.policy.scope.type === GLOBAL.type && p.policy.scope.id === undefined));
    if (!live.some((p) => p.when) && !(scoped && byId)) {
      return this.vote(
        live.map((p) => ({ p, when: scopeFilter(p.policy.scope, root), needsSubject: false })),
        true,
      );
    }
    return this.evaluateAsync(req, ctx, live, byId && scoped, root);
  }

  private async evaluateAsync(req: DecisionRequest, ctx: EvaluationContext, live: readonly LoadedPolicy[], readAncestors: boolean, root: readonly ResourceRef[] | undefined): Promise<Vote> {
    let ancestors = root;
    if (readAncestors) {
      const list = await ctx.ancestors(req.resource);
      if (list === null) throw new Error(`the ancestors of ${req.resource.type}:${req.resource.id} are unknown`);
      ancestors = list;
    }
    let cacheable = true;
    const entries: Entry[] = [];
    for (const p of live) {
      const scope = scopeFilter(p.policy.scope, ancestors);
      if (scope === FALSE) continue;
      if (!p.when) {
        entries.push({ p, when: scope, needsSubject: false });
        continue;
      }
      const c = await this.compile(p, req, ctx);
      if (!c.cacheable) cacheable = false;
      // A scope.* ref a request without id cannot read, even where the filter folded: the check of a
      // row still reads it and faults where it is missing, so no fold may list that row.
      const unread = c.unresolvedScope;
      // Decided without the row after all: a resource.* read it lacks sits under a junction that does not matter.
      if (c.filter.op === 'false' && !unread) continue;
      if (!c.needsSubject || (c.filter.op === 'true' && !unread)) {
        entries.push({ p, when: and(scope, c.filter), needsSubject: false });
      } else if (p.policy.effect === 'deny') {
        // B19: fail closed; the deny holds wherever the policy applies, with its own reason.
        entries.push({ p, when: scope, needsSubject: true });
      } else if (unread) {
        // B39: the vote is indeterminate.
        throw new Error(`${p.where}: its condition reads scope attributes, which a request without id cannot resolve`);
      }
      // A permit whose condition needs the row it was not given permits nothing (B19).
    }
    return this.vote(entries, cacheable);
  }

  private compile(p: LoadedPolicy, req: DecisionRequest, ctx: EvaluationContext): Promise<CompiledCondition> {
    const compiler = ctx.conditions as Partial<DefaultConditionCompiler>;
    if (typeof compiler.compileParsed === 'function') return compiler.compileParsed(p.when!, req, ctx);
    return ctx.conditions.compile(p.policy.when!, req, ctx) as Promise<CompiledCondition>;
  }

  private vote(entries: readonly Entry[], cacheable: boolean): Vote {
    const live = entries.filter((e) => e.when !== FALSE);
    const permits = live.filter((e) => e.p.policy.effect === 'permit');
    const denies = live.filter((e) => e.p.policy.effect === 'deny');
    const expiries = live.flatMap((e) => (e.p.expiresAt ? [e.p.expiresAt.getTime()] : []));
    const fields = fieldsOf(permits, denies);
    const blocking = denies.map((e) => ({ when: e.when, reason: reasonOf(e) }));
    return {
      model: this.name,
      permitWhen: permits.length === 0 ? FALSE : or(...permits.map((e) => e.when)),
      denyWhen: blocking.length === 0 ? FALSE : or(...blocking.map((e) => e.when)),
      ...(blocking.length > 0 ? { denies: blocking } : {}),
      ...(fields ? { fields } : {}),
      ...(expiries.length > 0 ? { validUntil: new Date(Math.min(...expiries)) } : {}),
      cacheable,
    };
  }

  /**
   * H18 (design §6.2): the permissions this principal's permit policies give at `at`, with the
   * conditions bound for the principal and now. `covers` reads a target's summary, so leaving out
   * a permission the target may hold is the unsafe side; an entry is conditional when it may not
   * hold for every row or in every session.
   * - At `$global` each permission is judged per type T of its `types` (`$global` when none), on
   *   the permits indexed for T; a scope other than `$global` holds below its node (conditional).
   *   Listed when some T has a permit, unconditional when every T has an unconditional one.
   * - `fields` (for `fields: true`) is the union over every permit found, conditional ones too
   *   (`*` for a permit without fields).
   * - At any other `at`, on `at`'s type with the scopes decided on the path of `at`.
   * - A permit that fails only on `actorTypes`, matches `principalTypes` only through a
   *   companion the principal carries now, or whose condition is FALSE now but reads the
   *   session (`readsSession`), is listed conditional: an impersonated session has another actor,
   *   other authn facts and a later time.
   * Deny policies add no entry: `summary` and `covers` check every candidate permission, and the
   * checks apply them.
   */
  async summarize(principal: Principal, at: ResourceRef, ctx: EvaluationContext): Promise<ModelSummary> {
    const index = this.index(await this.current());
    const atGlobal = (at.id === undefined || at.id === null) && at.type === GLOBAL.type;
    const ancestors = at.id !== undefined && at.id !== null ? (await ctx.ancestors(at)) ?? undefined : undefined;
    const out: { name: string; conditional: boolean; fields?: FieldSet }[] = [];
    for (const name of [...index.permissions()].sort()) {
      const def = ctx.permissions.get(name);
      if (!def || (!atGlobal && !def.types.includes(at.type))) continue;
      const req: DecisionRequest = { principal, permission: name, resource: at, env: { now: ctx.now } };
      const judged = new Map<LoadedPolicy, boolean | undefined>();
      const perType: { conditional: boolean; p: LoadedPolicy }[][] = [];
      for (const type of atGlobal ? (def.types.length > 0 ? def.types : [GLOBAL.type]) : [at.type]) {
        const found: { conditional: boolean; p: LoadedPolicy }[] = [];
        for (const p of index.candidates(name, type)) {
          if (!judged.has(p)) judged.set(p, await this.summaryJudgement(p, req, ctx, ancestors));
          const conditional = judged.get(p);
          if (conditional !== undefined) found.push({ conditional, p });
        }
        perType.push(found);
      }
      const listed = perType.filter((found) => found.length > 0);
      if (listed.length === 0) continue;
      // Not the vote's rule (union over the unconditional permits): on the rows where a conditional
      // permit holds the target reads its fields too, and the entry must not show fewer.
      const found = listed.flat();
      const permitFields = (k: 'read' | 'write') => unionFieldGlobs(...found.map((f) => (f.p.policy.fields ? f.p.policy.fields[k] ?? [] : ['*'])));
      const conditional = !perType.every((list) => list.some((f) => !f.conditional));
      out.push({ name, conditional, ...(def.fields === true ? { fields: { read: permitFields('read'), write: permitFields('write') } } : {}) });
    }
    return { model: this.name, permissions: out };
  }

  /**
   * For `summarize`: undefined when the permit never holds for the principal, else whether it is
   * conditional. Without ancestors a scope is `under` it, so a scoped permit is conditional at
   * `$global` and at a type ref. A condition that throws rejects the summary.
   */
  private async summaryJudgement(p: LoadedPolicy, req: DecisionRequest, ctx: EvaluationContext, ancestors: readonly ResourceRef[] | undefined): Promise<boolean | undefined> {
    if (p.policy.effect !== 'permit' || !targetsPrincipal(p, req, ctx.now)) return undefined;
    const scope = scopeFilter(p.policy.scope, ancestors);
    if (scope === FALSE) return undefined;
    const throughCompanion = p.principalTypes !== undefined && !p.principalTypes.has(req.principal.type);
    let conditional = scope !== TRUE || throughCompanion || !targets(p, req, ctx.now);
    if (p.when) {
      const c = await this.compile(p, req, ctx);
      if (c.filter.op === 'false') {
        if (c.cacheable && !readsSession(p.when)) return undefined;
        conditional = true;
      } else if (c.filter.op !== 'true') {
        conditional = true;
      }
    }
    return conditional;
  }

  /**
   * Checks a policy a write handler is about to store as this model would load it: shape, condition
   * with this model's functions, registered permissions, and an id no other store's policy uses.
   * One bad row would make every reload fail, and the model indeterminate, so the handler (L9's
   * `policy.put`) calls this first.
   */
  validate(policy: Omit<Policy, 'source'>, source = 'db'): void {
    if (!this.registry) throw new AuthzConfigError(`${this.name}: the model is used before init`);
    const p = loadPolicy({ ...policy, source }, 0, { source }, (c, where) => this.parser.parse(c, where));
    const holder = this.policies.storeOf.get(p.policy.id);
    if (holder !== undefined && holder !== source) throw new AuthzConfigError(`${p.where}: the id is already used by a policy from store ${JSON.stringify(holder)}`);
    new PolicyIndex([p], this.registry);
  }

  /** Boot refs for validateBoot (design §6.5 rules 7 and 10), fed through AbacContributor. */
  contribution(): AuthzContribution {
    const { loaded } = this.policies;
    const permissionRefs = loaded.flatMap((p) => p.policy.permissions.filter((name) => !name.includes('*')).flatMap((permission) => (p.policy.resourceTypes ?? [undefined]).map((type) => ({ permission, ...(type === undefined ? {} : { type }), source: `${this.name} policy ${JSON.stringify(p.policy.id)}` }))));
    const scopeRefs = loaded.flatMap((p) => {
      const types = new Set<string>(p.when?.facts.scopeTypes ?? []);
      if (p.policy.scope) types.add(p.policy.scope.type);
      return [...types].map((type) => ({ type, source: `${this.name} policy ${JSON.stringify(p.policy.id)}` }));
    });
    return { permissionRefs, scopeRefs };
  }

  private index(policies = this.policies): PolicyIndex {
    if (!this.registry) throw new AuthzConfigError(`${this.name}: the model is used before init`);
    return policies.index(this.registry);
  }

  /**
   * The loaded policies; while a load is due, outside every transaction the shared reload, and inside one a read
   * of this caller's own: there a load another caller started can be queued behind this caller's savepoint.
   */
  private current(): PolicySnapshot | Promise<PolicySnapshot> {
    if (this.loadedGeneration >= this.generation) return this.policies;
    // Inside a transaction a read sees that transaction (rows it may roll back, an older snapshot), so it is never kept.
    if (!(this.stores ?? []).every((s) => s.inTransaction?.() === false)) return this.read(true);
    return this.upTo(this.generation).then(() => this.policies);
  }

  /** Outside every transaction: waits until the policies are current for `target`, starting loads as needed; rejects when a load fails. */
  private async upTo(target: number): Promise<void> {
    while (this.loadedGeneration < target) {
      if (!this.reload) this.startLoad();
      await this.reload;
    }
  }

  private adopt(snapshot: PolicySnapshot, generation: number): void {
    this.policies = snapshot;
    this.loadedGeneration = generation;
    this.failed = false;
    this.retryDelay = this.retryMs;
  }

  private async read(index: boolean, storeVersions?: string): Promise<PolicySnapshot> {
    const stores = this.stores ?? [];
    const lists = await Promise.all(stores.map(async (s) => ({ store: s, policies: await s.load() })));
    const loaded: LoadedPolicy[] = [];
    const storeOf = new Map<string, string>();
    for (const { store, policies } of lists) {
      if (!Array.isArray(policies)) throw new AuthzConfigError(`${this.name}: policy store ${JSON.stringify(store.name)} did not load a list`);
      for (const raw of policies) {
        const p = loadPolicy(raw, loaded.length, { source: store.name }, (c, where) => this.parser.parse(c, where));
        loaded.push(p);
        storeOf.set(p.policy.id, store.name);
      }
    }
    // From what was loaded, not a second read of the stores, which a write in between could make disagree.
    const versions = createHash('sha256')
      .update(JSON.stringify(loaded.map((p) => p.policy)))
      .digest('hex')
      .slice(0, 16);
    const snapshot = new PolicySnapshot(loaded, storeOf, versions, storeVersions);
    if (index) snapshot.index(this.registry!);
    return snapshot;
  }

  /**
   * A read that may be adopted: the stores' versions first, so a write during the load is loaded at the next check (RBAC's
   * role check does the same). The versions travel on the snapshot, so a read that is never adopted labels nothing.
   */
  private async readLabelled(index: boolean): Promise<PolicySnapshot> {
    const read = this.checkMs > 0 ? await this.storeVersionsWithin() : undefined;
    return this.read(index, read !== undefined && 'versions' in read ? read.versions : undefined);
  }

  /**
   * One background load at a time. It serves the generation current when it starts; if invalidations
   * came meanwhile, the next one starts when it lands, so the data catches up without a request.
   */
  private startLoad(): void {
    const generation = this.generation;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const run = this.readLabelled(true).then(
      (snapshot) => {
        // A check's own read may have landed a newer generation meanwhile.
        if (generation > this.loadedGeneration) this.adopt(snapshot, generation);
      },
      (e: unknown) => {
        // A newer change came in meanwhile: the next load (for it) starts below, so this is no outage yet.
        if (generation === this.generation && generation > this.loadedGeneration) this.failed = true;
        throw e;
      },
    );
    this.reload = run.finally(() => {
      this.reload = undefined;
      if (this.failed) this.scheduleRetry();
      else if (this.loadedGeneration < this.generation) this.startLoad();
    });
    // Waiters see the failure; nobody else must get an unhandled rejection.
    this.reload.catch(() => undefined);
  }

  /** Retries a failed load on its own, so a change also takes effect when no request of this model comes (backoff to 60 s). */
  private scheduleRetry(): void {
    if (this.retryTimer || this.disposed) return;
    const delay = this.retryDelay;
    this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      // `failed` stays set while the retry runs, so routing keeps to the last good index meanwhile.
      if (this.failed && !this.reload && !this.disposed) this.startLoad();
    }, delay);
    this.retryTimer.unref?.();
  }

  /** Every `cache.policiesCheckSeconds` the stores' versions are compared with those of the served policies, so a change no invalidation announced is loaded too. */
  private startChecks(): void {
    if (this.checkTimer) clearInterval(this.checkTimer);
    this.checkTimer = undefined;
    if (this.checkMs <= 0 || this.disposed || (this.stores ?? []).every((s) => s instanceof ConfigPolicyStore)) return;
    // The check itself has run when this rejects: only the warning can throw, when no Log is registered.
    this.checkTimer = setInterval(() => void this.checkStores().catch(() => undefined), Math.min(this.checkMs, MAX_TIMER_MS));
    this.checkTimer.unref?.();
  }

  private async checkStores(): Promise<void> {
    // A load in flight labels its own snapshot; after a failed one the retry timer loads again.
    if (this.checking || this.reload || this.failed || this.disposed) return;
    this.checking = true;
    let read: VersionsRead;
    try {
      read = await this.storeVersionsWithin();
    } finally {
      this.checking = false;
    }
    if (this.disposed) return;
    if ('versions' in read) {
      this.failedChecks = 0;
      this.versionsUnreadable = false;
      // A snapshot whose own version read failed carries none, so it is loaded again.
      if (read.versions !== this.policies.storeVersions) this.changed();
      return;
    }
    // Fail closed after a blip: the reload decides, and a store that is down makes the model's pairs indeterminate.
    if (++this.failedChecks >= UNREADABLE_CHECKS_BEFORE_RELOAD) this.changed();
    if (!this.versionsUnreadable) {
      this.versionsUnreadable = true;
      const stores = (this.stores ?? []).filter((s) => !(s instanceof ConfigPolicyStore)).map((s) => s.name);
      this.log.warn({ model: this.name, stores: stores.join(', '), failure: read.failure, checks: UNREADABLE_CHECKS_BEFORE_RELOAD }, 'abac model ${model}: the version of policy store ${stores} cannot be read (${failure}); after ${checks} checks in a row that cannot read it, every check reloads the stores until it can');
    }
  }

  /** The stores' versions, or why they could not be read within half a check interval, so a hung read neither ends the check nor holds a load. */
  private storeVersionsWithin(): Promise<VersionsRead> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Half: a hung read fails before the next tick, which would find `checking` set and skip a whole interval.
    const limit = Math.min(this.checkMs, MAX_TIMER_MS) / 2;
    const late = new Promise<VersionsRead>((resolve) => {
      timer = setTimeout(() => resolve({ failure: `no answer within ${limit} ms` }), limit);
      timer.unref?.();
    });
    const read = this.storeVersionsNow().then(
      (versions): VersionsRead => ({ versions }),
      (e: unknown): VersionsRead => ({ failure: errorKind(e) }),
    );
    return Promise.race([read, late]).finally(() => clearTimeout(timer));
  }

  private async storeVersionsNow(): Promise<string> {
    const changing = (this.stores ?? []).filter((s) => !(s instanceof ConfigPolicyStore));
    return JSON.stringify(await Promise.all(changing.map((s) => s.version())));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    // A load or an init of this life that lands later is below the next life's generation: the guards drop it.
    this.generation++;
    this.loadedGeneration = this.generation;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    if (this.checkTimer) clearInterval(this.checkTimer);
    this.checkTimer = undefined;
  }
}

/**
 * Whether a condition may answer otherwise in another session of the same principal: it reads
 * `actor.*`, `env.*`, `principal.*` beyond id, type and attributes (authn facts and the like), or
 * calls a function (which sees the actor and env). Principal attributes come from the user store
 * and stay the same under impersonation.
 */
function readsSession(c: ParsedCondition): boolean {
  switch (c.kind) {
    case 'all':
    case 'any':
      return c.items.some(readsSession);
    case 'not':
      return readsSession(c.item);
    case 'fn':
      return true;
    case 'cmp':
      return sessionPath(c.attr) || (c.operand.kind === 'ref' && sessionPath(c.operand.ref));
  }
}

function sessionPath(p: ConditionPath): boolean {
  if (p.root === 'actor' || p.root === 'env') return true;
  if (p.root !== 'principal') return false;
  const [head] = p.path;
  if (head === 'attributes') return false;
  return !(p.path.length === 1 && (head === 'id' || head === 'type'));
}

function reasonOf(e: Entry): DenyReason {
  if (e.needsSubject) return { code: 'needs_subject', policy: e.p.policy.id, sortKey: e.p.policy.id };
  return { code: e.p.policy.reason ?? 'policy', policy: e.p.policy.id, priority: e.p.priority, sortKey: e.p.policy.id };
}

const intersectFieldGlobs = (lists: readonly (readonly string[])[]): string[] => lists.slice(1).reduce<string[]>((acc, l) => subtractFieldGlobs(acc, subtractFieldGlobs(acc, l)), [...lists[0]]);

/**
 * One field set per vote, though the engine applies it to every row the vote permits. So read and
 * write are the union over the permits that hold everywhere, and when none does, the intersection
 * over all of them: every permitted row matches one of them, so it gets no field a permit holding
 * there would not give. A permit without fields gives every field ('*'). Hide is the union over
 * the deny policies with fields (hiding more is safe).
 */
function fieldsOf(permits: readonly Entry[], denies: readonly Entry[]): FieldSet | undefined {
  const hides = denies.flatMap((e) => (e.p.policy.fields?.hide ? [e.p.policy.fields.hide] : []));
  const hide = hides.length > 0 ? unionFieldGlobs(...hides) : [];
  if (permits.length === 0 && hide.length === 0) return undefined;
  const unconditional = permits.filter((e) => e.when.op === 'true');
  const pick = (k: 'read' | 'write'): string[] => {
    const sets = (unconditional.length > 0 ? unconditional : permits).map((e) => (e.p.policy.fields ? e.p.policy.fields[k] ?? [] : ['*']));
    if (sets.length === 0) return [];
    return unconditional.length > 0 ? unionFieldGlobs(...sets) : intersectFieldGlobs(sets);
  };
  return { read: pick('read'), write: pick('write'), ...(hide.length > 0 ? { hide } : {}) };
}

/** The stores `authz.<model>.stores` names (design §8.3). */
export function storesFromConfig(model: string, ctx: Pick<ModelInitContext, 'config'>): PolicyStore[] {
  const names = ctx.config<readonly string[]>('stores', ABAC_DEFAULT_STORES);
  const policies = ctx.config<readonly unknown[]>('policies', []);
  // The schema covers authz.abac only, so a model under another name reads an unchecked section: a string would be
  // spread into one policy per character.
  if (!Array.isArray(names)) throw new AuthzConfigError(`authz.${model}.stores must be a list of policy store names`);
  if (!Array.isArray(policies)) throw new AuthzConfigError(`authz.${model}.policies must be a list of policies`);
  return names.map((name) => {
    if (name === 'ConfigPolicyStore') return new ConfigPolicyStore(policies);
    if (name === 'DbPolicyStore') return new DbPolicyStore();
    // AUTHZ_ABAC_CONFIGURATION_SCHEMA covers authz.abac only; a model under another name reads an unchecked section.
    throw new AuthzConfigError(`authz.${model}.stores names ${JSON.stringify(name)}, which is not a policy store (${ABAC_STORE_NAMES.join(', ')})`);
  });
}

/** `authz.<model>.cache.policiesCheckSeconds` in milliseconds; 0 or less: no check. */
function policiesCheckMs(model: string, ctx: Pick<ModelInitContext, 'config'>): number {
  const seconds = ctx.config<number>('cache.policiesCheckSeconds', DEFAULT_POLICIES_CHECK_SECONDS);
  // A model under another name reads an unchecked section: NaN or a string would never check.
  if (!Number.isFinite(seconds)) throw new AuthzConfigError(`authz.${model}.cache.policiesCheckSeconds must be a finite number of seconds`);
  return seconds * 1000;
}

/** db.Aliases.authz replaced `authz.<model>.connection`; a key left set fails, so policies never move database unnoticed. */
function refuseConnectionKey(model: string, ctx: Pick<ModelInitContext, 'config'>): void {
  if (ctx.config<unknown>('connection') === undefined) return;
  throw new AuthzConfigError(`authz.${model}.connection: removed; the authz tables use the ORM connection alias "${AUTHZ_CONNECTION}", so set db.Aliases.${AUTHZ_CONNECTION} to the connection name instead (default: "default")`);
}
