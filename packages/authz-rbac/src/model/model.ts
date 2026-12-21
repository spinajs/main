import { AuthorizationModel, AuthzClock, AuthzConfigError, CORE_FILTER_OPS, GLOBAL, engineLog, principalKey, resourceKey, thrownError, unionFieldGlobs } from '@spinajs/authz';
import type { DecisionRequest, EvaluationContext, FieldSet, IRCompileContext, ListPlanRequest, ListSupport, ListSupportContext, ModelCapabilities, ModelListPlan, ModelInitContext, ModelSummary, AuthzLog, Permission, PermissionDef, PermissionRegistry, Principal, ResourceRef, ResourceType, Vote } from '@spinajs/authz';

import type { IRFragment } from '@spinajs/authz-ir';
import { Configuration } from '@spinajs/configuration';
import { Injectable, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

import { AdminRuleStore } from '../admin/ports.js';
import { RbacOptions } from '../host/options.js';
import { rbacStoreOptions, registerRbacServices } from '../host/wire.js';
import { isDbRbacStore } from '../stores/db-store.js';
import type { RbacStoreKind } from '../stores/defaults.js';
import type { Assignment, AssignmentStore, AssignmentSubject, LinkStore, MembershipStore, RoleStore, RuleDef, RuleStore, SubjectResolver } from '../contracts.js';
import { AssignmentCache, DEFAULT_ASSIGNMENTS_TTL_SECONDS, DEFAULT_MAX_CACHED_SUBJECTS, DEFAULT_ROLES_CHECK_SECONDS } from './cache.js';
import { RBAC_SUMMARY_STEPS, createRbacExtensions, liveAssignments, rbacTables, rbacState, readRbacInput, runRbacPipeline } from './evaluate.js';
import { effectiveRole } from './ladder/steps.js';
import { rbacListPlan } from './list/plan.js';
import { rbacListSupport, ruleCanMatch } from './list/support.js';
import { isDbRulesMarker, ruleStoreParts } from './rules/extension.js';
import { unlessRowRules } from './rules/steps.js';
import type { RbacExtension, RbacInput, RbacSources } from './evaluate.js';
import { compileGrants } from './grants.js';
import type { GrantIndex } from './grants.js';
import { assignmentProblem, compileRoles } from './roles.js';
import { RbacSubjectResolver, WILDCARD_ID, groupPrincipalConfig } from './sets/resolver.js';
import { serviceRolesKeyProblem } from './service-roles-key.js';
import { SetsExtension } from './sets/extension.js';
import type { AssignmentProblem, CompileRolesOptions, RoleGraph } from './roles.js';
import { isTokenRoleExtension, tokenRoleExtension } from '../token/extension.js';
import { rbacToIR, reportRuleWrites } from '../ir.js';
import { principalTypesIn } from './principal-types.js';
import { setsWithinIn } from './sets-within.js';

export interface RbacModelOptions {
  readonly roles: RoleStore;
  readonly assignments: AssignmentStore;
  /** Default: RbacSubjectResolver (principal, companions, group member set, subject sets), with `authz.rbac.groupPrincipal`. */
  readonly subjects?: SubjectResolver;
  /** At most one in-memory store (ConfigRuleStore) and one other (DbRuleStore). */
  readonly rules?: RuleStore | readonly RuleStore[];
  readonly links?: LinkStore;
  /** The closure of subject sets; absent: sets are one level deep. */
  readonly membership?: MembershipStore;
  /** Default: one instance from each factory of DEFAULT_RBAC_EXTENSIONS, built with these options. The model adds tokenRoleExtension last either way. */
  readonly extensions?: readonly RbacExtension[];
  /** Default: the host log under the name 'authz-rbac'. */
  readonly log?: Pick<AuthzLog, 'warn'>;
  /** Times the assignment cache TTL and the role version check; default: the system clock. */
  readonly clock?: { now(): Date };
}

interface Loaded {
  readonly version: string;
  readonly graph: RoleGraph;
  readonly registry: PermissionRegistry;
  readonly anonymousRoles: readonly string[];
  readonly serviceRoles: ReadonlyMap<string, readonly string[]>;
  readonly assignments: AssignmentCache;
  readonly rolesCheckMs: number;
}

const PROBLEM_TEXT: Readonly<Record<AssignmentProblem, string>> = {
  unknown_role: 'is not defined',
  not_assignable: 'is not assignable',
  wrong_scope_type: 'cannot be assigned at $global (scopeTypes)',
};

/**
 * The RBAC model. Registered under AuthorizationModel as `RbacModel`: a domain whose `authz.models` lists it gets its
 * own instance, which wires its stores, RbacContributor, RbacService and LinkResolver into that domain's container
 * in `init`. `new RbacModel(options)` builds one over given stores instead, and wires nothing.
 */
@PerChildInstance()
@Injectable(AuthorizationModel)
export class RbacModel extends AuthorizationModel {
  readonly name = 'rbac';
  // Set by the constructor when it gets options, else by init.
  capabilities!: ModelCapabilities;
  extensions!: readonly RbacExtension[];

  private opts!: RbacModelOptions;
  private log!: Pick<AuthzLog, 'warn'>;
  private loaded?: Loaded;
  private grants?: GrantIndex;
  private readonly warnedRoles = new Set<string>();
  private readonly warnedAssignments = new Set<string>();
  private readonly warnedListRules = new Set<string>();
  private warnedMaxPlanSubjects = false;
  private storedRulesAt?: { readonly version: string; readonly rules: readonly RuleDef[] };
  /** Moves on every invalidate, so a request does not keep a membership read from before it. */
  private invalidations = 0;
  /*
   * Role reload on a RoleStore version change: every stale mark bumps roleMarks; the
   * roles are fresh while rolesFreshAt has caught up. A reload records the mark it started at, so a
   * mark that lands during it leaves the roles stale and the next request reloads again.
   */
  private roleMarks = 0;
  private rolesFreshAt = 0;
  private reloading?: Promise<void>;
  private checking?: Promise<void>;
  private lastRoleCheck = 0;
  /** A reload or version check failed and none has succeeded since. */
  private rolesBroken = false;
  private defaultResolver?: RbacSubjectResolver;

  constructor(opts?: RbacModelOptions) {
    super();
    if (opts) this.configure(opts);
  }

  private configure(opts: RbacModelOptions): void {
    this.opts = opts;
    this.log = opts.log ?? engineLog('authz-rbac');
    // The token role rules run on every model and last: a later gather that returns fresh assignments
    // or a fresh request would undo them, and an app that passes `extensions` must not lose them.
    const given = opts.extensions ?? createRbacExtensions(opts);
    const token = given.find(isTokenRoleExtension) ?? tokenRoleExtension(opts);
    this.extensions = Object.freeze([...given.filter((e) => !isTokenRoleExtension(e)), token]);
    // Only the ops the votes emit: the boot refuses a declared native op without its filter (boot rule 4).
    const residuals = [...new Set([...CORE_FILTER_OPS, ...this.extensions.flatMap((e) => e.residuals ?? [])])];
    this.capabilities = Object.freeze({
      effects: Object.freeze(['permit', 'deny'] as const),
      residuals: Object.freeze(residuals),
      sync: 'after-preload',
      fields: true,
      needsSubject: this.extensions.some((e) => e.capabilities?.needsSubject === true),
      resourceTypes: '*',
    });
  }

  async init(ctx: ModelInitContext): Promise<void> {
    if (!this.opts) await this.wire(ctx.container);
    await refuseUnreachableStores(this.opts);
    for (const ext of this.extensions) await ext.init?.(ctx);
    if (!this.opts.subjects) this.defaultResolver = new RbacSubjectResolver({ groupPrincipal: groupPrincipalConfig(ctx) });
    const version = await this.opts.roles.version();
    const { roles, ladders } = await this.opts.roles.load();
    const graph = compileRoles(roles, ladders, { extraEdges: this.extraEdges() });
    for (const ext of this.extensions) for (const filter of ext.nativeFilters?.() ?? []) ctx.registerNativeFilter(filter);
    const { rolesCheckMs, ...cache } = cacheConfig(ctx);
    if (!this.warnedMaxPlanSubjects && ctx.config<unknown>('maxPlanSubjects', undefined) !== undefined) {
      this.warnedMaxPlanSubjects = true;
      this.log.warn({}, 'rbac: authz.rbac.maxPlanSubjects is no longer read; a list term carries every subject, so remove the key');
    }
    const assignments = new AssignmentCache(this.opts.assignments, { ...cache, clock: this.clock(), model: this.name });
    this.loaded = { version, graph, registry: ctx.permissions, anonymousRoles: anonymousRoles(ctx, graph), serviceRoles: serviceRoles(ctx, graph), assignments, rolesCheckMs };
    this.grants = undefined;
    this.roleMarks = 0;
    this.rolesFreshAt = 0;
    this.reloading = undefined;
    this.checking = undefined;
    this.lastRoleCheck = this.clock().now().getTime();
    this.rolesBroken = false;
  }

  /** The compiled role graph. @throws AuthzConfigError before `init` */
  roleGraph(): RoleGraph {
    return this.state().graph;
  }

  /** The permission registry of the domain where `init` ran. @throws AuthzConfigError before `init` */
  permissions(): PermissionRegistry {
    return this.state().registry;
  }

  /**
   * The grant index, compiled on first use (the registry is complete only after every model's init),
   * then the extensions' compile hooks; the contributor calls it at boot.
   * @throws UnknownPermission or AuthzConfigError for a bad grant or a failing compile hook
   */
  grantIndex(): GrantIndex {
    if (this.grants) return this.grants;
    const { graph, registry } = this.state();
    this.grants = this.compileIndex(graph, registry);
    return this.grants;
  }

  /** This model's part of the policy IR, from the roles and grants of `init` and the config rules. @throws AuthzConfigError before `init` */
  toIR(ctx: IRCompileContext): IRFragment {
    reportRuleWrites(ctx.pending);
    const { config, db } = ruleStoreParts(this.opts.rules);
    const principalTypes = principalTypesIn(ctx);
    return rbacToIR(this.roleGraph(), this.grantIndex(), this.permissions(), { model: this.name, rules: config?.all() ?? [], storedRules: db?.name, setsWithin: setsWithinIn(ctx), ...(principalTypes === undefined ? {} : { principalTypes }) });
  }

  applies(permission: PermissionDef, _type: ResourceType): boolean {
    const index = this.grantIndex();
    return index.granted(permission.name) || index.denied(permission.name);
  }

  /** At boot (boot rule 12) and per call: whether lists of `permission` on `type` can be planned. */
  listSupport(permission: PermissionDef, type: ResourceType, ctx?: ListSupportContext): ListSupport {
    const { graph } = this.state();
    const grants = this.grantIndex();
    const { ladders, implies } = rbacTables(this.extensions, graph, grants);
    const { config } = ruleStoreParts(this.opts.rules);
    return rbacListSupport({ graph, grants, ...(ladders ? { ladders } : {}), ...(implies ? { implies } : {}), rules: config?.all() ?? [] }, permission.name, type, ctx?.relation);
  }

  /** The gathered input of the type-level request `{ type }`, through `cap`, as a list plan (rbacListPlan). */
  async listPlan(req: ListPlanRequest, ctx: EvaluationContext): Promise<ModelListPlan> {
    await this.freshRoles();
    const supported = this.listSupport(req.permission, req.type, { relation: ctx.relation.bind(ctx) });
    if (supported !== true) throw new Error(supported.reason);
    const request: DecisionRequest = { principal: req.principal, ...(req.actor ? { actor: req.actor } : {}), permission: req.permission.name, resource: { type: req.type }, ...(req.env ? { env: req.env } : {}), ...(req.fresh === true ? { fresh: true } : {}) };
    await this.refuseListRules(req.permission.name, req.type, ctx.now);
    const read = await readRbacInput(request, ctx, this.sources());
    // Every stored rule was checked above; the DB store's marker is not a rule.
    const input = { ...read, rowDependentRules: (read.rowDependentRules ?? []).filter((id) => !isDbRulesMarker(id)) };
    return rbacListPlan(rbacState(input, 'cap'));
  }

  /** Plans read stored roles, assignments, sets and links, whose changes this package announces, and the principal's state; time only through validUntil. */
  listPlanCacheable(): boolean {
    return true;
  }

  /**
   * A live rule, config or stored, that can match `permission` on `type` narrows checks a
   * plan cannot follow, so the list fails closed. Rules stored before the permission became `list: true`
   * are found here; RbacRuleListGuard refuses new ones.
   * @throws Error naming the rule (the engine makes it deny-all model_error)
   */
  private async refuseListRules(permission: Permission, type: ResourceType, now: Date): Promise<void> {
    const { config, db } = ruleStoreParts(this.opts.rules);
    const rules = [...(config?.all() ?? []), ...(db ? await this.storedRules(db) : [])];
    // An invalid Date is live: every rule narrows, so one the store could not read refuses the list.
    const live = (r: RuleDef) => r.expiresAt == null || !(r.expiresAt.getTime() <= now.getTime());
    const blocking = rules.find((r) => live(r) && ruleCanMatch(r, permission, type));
    if (!blocking) return;
    const text = `rbac: rule '${blocking.id}' (${blocking.kind}, source: ${blocking.source}) can apply to ${permission} on ${JSON.stringify(type)}, so lists of it are refused; delete or narrow the rule`;
    if (!this.warnedListRules.has(blocking.id)) {
      this.warnedListRules.add(blocking.id);
      this.log.warn({ rule: blocking.id, ruleKind: blocking.kind, source: blocking.source, permission, resourceType: type }, 'rbac: rule ${rule} (${ruleKind}, source: ${source}) can apply to ${permission} on ${resourceType}, so lists of it are refused; delete or narrow the rule');
    }
    throw new Error(text);
  }

  /** The DB rule store whole, read again only when its version moves. */
  private async storedRules(db: RuleStore): Promise<readonly RuleDef[]> {
    if (!(db instanceof AdminRuleStore)) throw new Error(`rbac: rule store '${db.name}' cannot list its rules, so no list can be planned (a stored rule could narrow it)`);
    const version = await db.version();
    if (this.storedRulesAt?.version === version) return this.storedRulesAt.rules;
    const rules: RuleDef[] = [];
    for (let offset = 0; ; ) {
      const { items, total } = await db.find({}, { limit: STORED_RULES_PAGE, offset });
      rules.push(...items);
      offset += items.length;
      if (items.length === 0 || offset >= total) break;
    }
    this.storedRulesAt = { version, rules };
    return rules;
  }

  /**
   * A Vote without IO when the roles are fresh, the principal's assignments are cached and the
   * request is type-level, else a promise.
   */
  evaluate(req: DecisionRequest, ctx: EvaluationContext): Vote | Promise<Vote> {
    this.state();
    if (this.rolesFreshAt < this.roleMarks) return this.ensureRoles().then(() => this.evaluateNow(req, ctx));
    return this.evaluateNow(req, ctx);
  }

  private evaluateNow(req: DecisionRequest, ctx: EvaluationContext): Vote | Promise<Vote> {
    const input = readRbacInput(req, ctx, this.sources());
    return input instanceof Promise ? input.then((i) => runRbacPipeline(i)) : runRbacPipeline(input);
  }

  /**
   * The roles that hold at `at` after the ceiling, and every permission a check would permit for
   * some row. Each permission runs the pipeline, so an entry agrees with the votes. At `$global` a
   * permission is judged on `{ type: T }` per type of its `types`: a request on `$global` itself is
   * concrete and would miss type and glob patterns and bare-type and scoped assignments. The full
   * rules are in docs/authz/storage-and-check-flow.md ("The RBAC model", summaries).
   */
  async summarize(principal: Principal, at: ResourceRef, ctx: EvaluationContext): Promise<ModelSummary> {
    await this.freshRoles();
    const sources = this.sources();
    const { registry } = this.state();
    const atGlobal = at.type === GLOBAL.type && at.id == null;
    const typed = (types: readonly string[]): ResourceRef[] => (atGlobal && types.length > 0 ? types.map((type) => ({ type })) : [at]);
    const held = async (ref: ResourceRef) => unlessRowRules(await readRbacInput({ principal, permission: ROLES_PROBE, resource: ref }, ctx, sources), (i) => liveAssignments(i)).value;
    const { live } = await held(at);
    const names = new Set<string>();
    for (const ref of typed([...new Set(registry.all().flatMap((d) => d.types))])) {
      const { live: here, scoped } = await held(ref);
      for (const l of [...here, ...scoped]) for (const p of sources.grants.permissions(l.role)) names.add(p);
    }
    const permissions: { name: Permission; conditional: boolean; fields?: FieldSet }[] = [];
    for (const name of [...names].sort()) {
      const def = registry.get(name);
      if (def === undefined || (!atGlobal && !def.types.includes(at.type))) continue;
      const votes: Vote[] = [];
      let exact = true;
      for (const ref of typed(def.types)) {
        const run = unlessRowRules(await readRbacInput({ principal, permission: name, resource: ref }, ctx, sources), (i) => runRbacPipeline(i, RBAC_SUMMARY_STEPS));
        votes.push(run.value);
        exact &&= run.exact;
      }
      const permitting = votes.filter((v) => v.permitWhen.op !== 'false' && v.denyWhen.op !== 'true');
      if (permitting.length === 0) continue;
      const conditional = !exact || !votes.every((v) => v.permitWhen.op === 'true' && v.denyWhen.op === 'false');
      const fields = permitting.every((v) => v.fields) ? { read: unionFieldGlobs(...permitting.map((v) => v.fields!.read ?? ['*'])), write: unionFieldGlobs(...permitting.map((v) => v.fields!.write ?? ['*'])) } : undefined;
      permissions.push({ name, conditional, ...(fields ? { fields } : {}) });
    }
    const { ladders } = rbacTables(this.extensions, sources.roles, sources.grants);
    const roles = live.map((l) => ({ role: effectiveRole(ladders, l), scope: l.scope, ...(l.expiresAt ? { expiresAt: l.expiresAt.toISOString() } : {}) }));
    return { model: this.name, roles, permissions };
  }

  /**
   * For RbacService.rolesOf: the gathered input of a request by `principal` at `at`, the roles
   * reloaded first when stale. Run liveAssignments over it.
   */
  async inputAt(principal: Principal, at: ResourceRef, ctx: EvaluationContext): Promise<RbacInput> {
    await this.freshRoles();
    return readRbacInput({ principal, permission: ROLES_PROBE, resource: at }, ctx, this.sources());
  }

  /**
   * For RbacService.subjectKeysOf: the principal's subjects and assignments at ctx.now, with the sets
   * SetsExtension adds from them (direct memberships, nested sets), the roles reloaded first when stale.
   */
  async subjectsInput(principal: Principal, ctx: EvaluationContext): Promise<RbacInput> {
    await this.freshRoles();
    // The other extensions add no subjects, and rules would ask the context for attributes the service cannot give.
    const extensions = this.extensions.filter((e) => e instanceof SetsExtension);
    return readRbacInput({ principal, permission: ROLES_PROBE, resource: GLOBAL }, ctx, { ...this.sources(), extensions });
  }

  /** Roles the config gives at GLOBAL without an assignment row (anonymousRoles, serviceRoles). */
  configRoles(): ReadonlySet<string> {
    const { anonymousRoles, serviceRoles } = this.state();
    return new Set([...anonymousRoles, ...[...serviceRoles.values()].flat()]);
  }

  /** The link store of the options (share links). */
  get linkStore(): LinkStore | undefined {
    return this.opts?.links;
  }

  /** The model clock's now (assignment cache TTL). */
  currentTime(): Date {
    return this.clock().now();
  }

  private async freshRoles(): Promise<void> {
    this.state();
    if (this.rolesFreshAt < this.roleMarks) await this.ensureRoles();
  }

  private sources(): RbacSources {
    const loaded = this.state();
    return {
      roles: loaded.graph,
      grants: this.grantIndex(),
      assignments: this.opts.assignments,
      subjects: this.resolver(),
      rules: this.opts.rules,
      links: this.opts.links,
      extensions: this.extensions,
      configAssignments: (subjects) => configAssignments(loaded, subjects),
      load: (subjects, c, fresh) => loaded.assignments.read(subjects, c, { fresh }),
      ...(this.opts.membership ? { setsOf: (keys: readonly string[], ctx: EvaluationContext) => this.setsOf(keys, ctx) } : {}),
      onUnknownRole: (a) => this.unknownRole(a),
      onRefusedAssignment: (a, problem) => this.refusedAssignment(a, problem),
    };
  }

  /**
   * Kept per request and member key list once read, until the next invalidate; the assignment cache is
   * the cross-request cache. A read still in flight is not shared: a check inside a savepoint that
   * awaited a read another check issued on the enclosing level would wait for a statement queued
   * behind its own savepoint. A failed read is not kept.
   */
  private async setsOf(memberKeys: readonly string[], ctx: EvaluationContext): Promise<readonly MemberSet[]> {
    const key = `${SETS_MEMO}${ctx.now.getTime()}:${JSON.stringify([...memberKeys].sort())}`;
    const known = ctx.cache.get(key);
    if (known instanceof KnownSets && known.invalidations === this.invalidations) return known.sets;
    const invalidations = this.invalidations;
    const sets = await this.opts.membership!.setsOf(memberKeys, ctx.now);
    if (invalidations === this.invalidations) ctx.cache.set(key, new KnownSets(invalidations, sets));
    return sets;
  }

  /**
   * Reloads stale roles (and checks the role store version every `cache.rolesCheckSeconds`), then
   * loads the assignments of the principal's subjects into the request (ctx.cache) and across
   * requests (per subject, TTL): through the gathering phase, so the subject sets the extensions
   * add are loaded too (one store read for the principal and its companions, one for its sets).
   */
  async preload(principal: Principal, ctx: EvaluationContext): Promise<void> {
    const { rolesCheckMs } = this.state();
    const now = this.clock().now().getTime();
    if (rolesCheckMs > 0 && (now - this.lastRoleCheck >= rolesCheckMs || now < this.lastRoleCheck)) await this.checkRoleVersion();
    await this.ensureRoles();
    await readRbacInput({ principal, permission: ROLES_PROBE, resource: GLOBAL }, ctx, this.sources());
  }

  /**
   * Drops cached assignments (AssignmentCache.invalidate). A `role:` or `model:rbac` tag, `*`, an
   * unknown tag or a malformed list also marks the roles stale: the next request re-reads the role
   * store version and recompiles when it changed.
   */
  invalidate(tags: readonly string[]): void {
    this.invalidations++;
    if (!this.loaded) return;
    this.loaded.assignments.invalidate(tags);
    if (touchesRoles(tags, this.name)) this.roleMarks++;
  }

  /**
   * The role store version the roles were compiled from. After a failed reload or version check it
   * is a distinct stale value, so the host drops decisions cached under the old roles and recompiles
   * its routes, while the votes fail closed.
   */
  version(): string {
    if (!this.loaded) return '';
    return this.rolesBroken ? `${this.loaded.version}#stale:${this.roleMarks}` : this.loaded.version;
  }

  private extraEdges(): CompileRolesOptions['extraEdges'] {
    const sources = this.extensions.flatMap((e) => (e.extraEdges ? [e.extraEdges] : []));
    if (sources.length === 0) return undefined;
    return (defs, ladders) => sources.flatMap((edges) => [...edges(defs, ladders)]);
  }

  private compileIndex(graph: RoleGraph, registry: PermissionRegistry): GrantIndex {
    const index = compileGrants(graph, registry);
    for (const ext of this.extensions) ext.compile?.(graph, index, registry);
    for (const { role, glob } of index.unmatchedGlobs) this.log.warn({ role, glob }, 'rbac role ${role} grants ${glob}, which matches no registered permission');
    for (const { role, glob } of index.droppedFields) this.log.warn({ role, glob }, 'rbac role ${role} grants ${glob} with fields, but no permission it matches takes fields; the fields are ignored');
    return index;
  }

  /** Resolves once the roles are at least as fresh as the latest stale mark seen now; one reload runs at a time. */
  private async ensureRoles(): Promise<void> {
    const wanted = this.roleMarks;
    while (this.rolesFreshAt < wanted) {
      if (!this.reloading) {
        const run: Promise<void> = this.reloadRoles().finally(() => {
          if (this.reloading === run) this.reloading = undefined;
        });
        this.reloading = run;
      }
      await this.reloading;
    }
  }

  /*
   * Fails closed: roles that do not load or compile (or drop a config role) reject every vote that
   * needs them, and the next request tries again. Keeping the last good graph would keep granting
   * what the operator just removed.
   */
  private async reloadRoles(): Promise<void> {
    const mark = this.roleMarks;
    try {
      // Version before load: a version read after the load could label older content as newer.
      const version = await this.opts.roles.version();
      const base = this.state();
      if (version !== base.version) {
        const { roles, ladders } = await this.opts.roles.load();
        const graph = compileRoles(roles, ladders, { extraEdges: this.extraEdges() });
        const grants = this.compileIndex(graph, base.registry);
        refuseConfigRoles(graph, base);
        this.loaded = { ...this.state(), version, graph };
        this.grants = grants;
      }
      this.lastRoleCheck = this.clock().now().getTime();
      if (mark > this.rolesFreshAt) this.rolesFreshAt = mark;
      this.rolesBroken = false;
    } catch (e) {
      this.rolesBroken = true;
      this.log.warn({ error: thrownError(e) }, 'rbac: reloading the role definitions failed; RBAC votes fail until a reload succeeds');
      throw e;
    }
  }

  /** Marks the roles stale when the store version moved; one check runs at a time. An unreadable version marks them stale too (fail closed). */
  private checkRoleVersion(): Promise<void> {
    if (this.checking) return this.checking;
    const run: Promise<void> = (async () => {
      try {
        const version = await this.opts.roles.version();
        this.lastRoleCheck = this.clock().now().getTime();
        if (version !== this.state().version) this.roleMarks++;
      } catch (e) {
        this.roleMarks++;
        this.rolesBroken = true;
        throw e;
      }
    })().finally(() => {
      if (this.checking === run) this.checking = undefined;
    });
    this.checking = run;
    return run;
  }

  /** The SubjectResolver of the options, else the RbacSubjectResolver built at init. */
  private resolver(): SubjectResolver {
    return this.opts.subjects ?? this.defaultResolver ?? new RbacSubjectResolver();
  }

  private clock(): { now(): Date } {
    return this.opts?.clock ?? SYSTEM_CLOCK;
  }

  /** Builds the options from the domain's config and DI, then registers the model's services in `container`. */
  private async wire(container: IContainer): Promise<void> {
    const configuration = await container.resolve<Configuration>(Configuration);
    const clock = await container.resolve<AuthzClock>(AuthzClock);
    const custom = container.hasRegistered(RbacOptions) ? await (await container.resolve<RbacOptions>(RbacOptions)).options(container) : {};
    const settings = { clock, ...custom };
    this.configure(await rbacStoreOptions(container, configuration, settings));
    registerRbacServices(container, this, settings.service);
  }

  private state(): Loaded {
    if (!this.loaded) throw new AuthzConfigError("RBAC model 'rbac' is used before its init ran");
    return this.loaded;
  }

  private unknownRole(a: Assignment): void {
    if (this.warnedRoles.has(a.role)) return;
    this.warnedRoles.add(a.role);
    this.log.warn({ assignmentId: a.id, source: a.source, role: a.role }, 'rbac: assignment ${assignmentId} (source: ${source}) names unknown role ${role}; assignments of this role are ignored');
  }

  private refusedAssignment(a: Assignment, problem: Exclude<AssignmentProblem, 'unknown_role'>): void {
    if (this.warnedAssignments.has(a.id)) return;
    this.warnedAssignments.add(a.id);
    const fields = { assignmentId: a.id, source: a.source, scope: resourceKey(a.scope), role: a.role, scopeType: a.scope.type };
    if (problem === 'not_assignable') this.log.warn(fields, 'rbac: assignment ${assignmentId} (source: ${source}) at ${scope} is ignored: role ${role} is not assignable');
    else this.log.warn(fields, 'rbac: assignment ${assignmentId} (source: ${source}) at ${scope} is ignored: the scopeTypes of role ${role} leave out ${scopeType}');
  }
}

// The configuration schema checks the shapes; whether a role exists and is assignable needs the role graph.
// An unvalidated configuration still gets here, and a string would be read as one role name per character.
function anonymousRoles(ctx: ModelInitContext, graph: RoleGraph): readonly string[] {
  const value = ctx.config<readonly string[]>('anonymousRoles', []);
  if (!Array.isArray(value)) throw new AuthzConfigError('authz.rbac.anonymousRoles must be an array of role names');
  for (const role of value) refuseConfigRole(graph, role, 'authz.rbac.anonymousRoles');
  return Object.freeze([...value]);
}

function serviceRoles(ctx: ModelInitContext, graph: RoleGraph): ReadonlyMap<string, readonly string[]> {
  const value = ctx.config<Readonly<Record<string, readonly string[]>>>('serviceRoles', {});
  const out = new Map<string, readonly string[]>();
  for (const [key, roles] of Object.entries(value)) {
    const keyProblem = serviceRolesKeyProblem(key);
    if (keyProblem) throw new AuthzConfigError(`authz.rbac.serviceRoles['${key}'] ${keyProblem}`);
    if (!Array.isArray(roles)) throw new AuthzConfigError(`authz.rbac.serviceRoles['${key}'] must be an array of role names`);
    for (const role of roles) refuseConfigRole(graph, role, `authz.rbac.serviceRoles['${key}']`);
    out.set(key, Object.freeze([...roles]));
  }
  return out;
}

/**
 * A DB store whose connection or tables are missing would pass the boot and then fail every check
 * closed (model_error), so the boot is refused, naming each store and what it misses.
 */
async function refuseUnreachableStores(opts: RbacModelOptions): Promise<void> {
  const rules = opts.rules === undefined ? [] : Array.isArray(opts.rules) ? opts.rules : [opts.rules];
  const stores: [RbacStoreKind, unknown][] = [['roles', opts.roles], ['assignments', opts.assignments], ...rules.map((r): [RbacStoreKind, unknown] => ['rules', r]), ['links', opts.links], ['membership', opts.membership]];
  const problems: string[] = [];
  for (const [kind, store] of stores) {
    if (!isDbRbacStore(store)) continue;
    const problem = await store.storageProblem();
    if (problem) problems.push(`${store.constructor.name} (authz.rbac.stores.${kind}): ${problem}`);
  }
  if (problems.length === 0) return;
  throw new AuthzConfigError(`The RBAC database stores cannot reach their tables. ${problems.join('. ')}. With roles in config only and no database, name the in-memory stores instead: authz.rbac.stores.assignments: ['MemoryAdminAssignmentStore'] and authz.rbac.stores.links: ['MemoryLinkStore'] (or []), each class registered in DI under its name`);
}

/** The config roles read at init must still be assignable at GLOBAL in a reloaded graph. */
function refuseConfigRoles(graph: RoleGraph, loaded: Loaded): void {
  for (const role of loaded.anonymousRoles) refuseConfigRole(graph, role, 'authz.rbac.anonymousRoles');
  for (const [key, roles] of loaded.serviceRoles) for (const role of roles) refuseConfigRole(graph, role, `authz.rbac.serviceRoles['${key}']`);
}

/** Tags that cannot reach role definitions leave them alone; everything else may (fail safe). */
const NOT_ROLE_PREFIXES = ['subject:', 'scope:', 'link:', 'policy:', 'rule:', 'model:'];

function touchesRoles(tags: readonly string[], model: string): boolean {
  if (!Array.isArray(tags)) return true;
  return (tags as readonly unknown[]).some((t) => typeof t !== 'string' || t.startsWith('role:') || t === `model:${model}` || !NOT_ROLE_PREFIXES.some((p) => t.startsWith(p)));
}

function refuseConfigRole(graph: RoleGraph, role: string, where: string): void {
  const problem = assignmentProblem(graph, role, GLOBAL);
  if (problem) throw new AuthzConfigError(`${where}: role '${role}' ${PROBLEM_TEXT[problem]}`);
}

function configAssignments(loaded: Loaded, subjects: readonly AssignmentSubject[]): Assignment[] {
  const out: Assignment[] = [];
  const add = (subject: AssignmentSubject, roles: readonly string[], source: string) => {
    for (const role of roles) out.push({ id: `${source}:${role}`, subject, role, scope: GLOBAL, source });
  };
  for (const s of subjects) {
    // Config roles belong to the principal itself; its wildcard would add them twice.
    if ('set' in s || s.id === WILDCARD_ID) continue;
    if (s.type === 'anonymous') add(s, loaded.anonymousRoles, 'config:anonymousRoles');
    const service = loaded.serviceRoles.get(principalKey(s));
    if (service) add(s, service, 'config:serviceRoles');
  }
  return out;
}

const SYSTEM_CLOCK = { now: () => new Date() };

function cacheConfig(ctx: ModelInitContext): { ttlMs: number; maxEntries: number; rolesCheckMs: number } {
  const ttl = ctx.config<number>('cache.assignmentsTtlSeconds', DEFAULT_ASSIGNMENTS_TTL_SECONDS);
  const max = ctx.config<number>('cache.maxSubjects', DEFAULT_MAX_CACHED_SUBJECTS);
  const check = ctx.config<number>('cache.rolesCheckSeconds', DEFAULT_ROLES_CHECK_SECONDS);
  // An unvalidated configuration still gets here: NaN, Infinity or a string would keep assignments, or roles, unchecked forever.
  if (!Number.isFinite(ttl)) throw new AuthzConfigError('authz.rbac.cache.assignmentsTtlSeconds must be a finite number of seconds');
  if (!Number.isFinite(check)) throw new AuthzConfigError('authz.rbac.cache.rolesCheckSeconds must be a finite number of seconds');
  return { ttlMs: ttl * 1000, maxEntries: max, rolesCheckMs: check * 1000 };
}

/** The permission of the requests that only read which roles hold (steps 1–3 never read it). */
const ROLES_PROBE: Permission = 'rbac:roles';

const SETS_MEMO = '\u0000rbac:sets:';

type MemberSet = { readonly setKey: string; readonly expiresAt?: Date };

class KnownSets {
  constructor(
    readonly invalidations: number,
    readonly sets: readonly MemberSet[],
  ) {}
}

const STORED_RULES_PAGE = 500;
