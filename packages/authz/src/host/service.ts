import { Container, Inject, Injectable, PerChildInstance, Service } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';
import { ActionHookFailed, ActionRefused, Hooks } from '@spinajs/hooks';
import { deepFreeze, quote as q } from '@spinajs/util';

import { AccessDenied, AuthzConfigError } from '../contracts/errors.js';
import { AuthorizationModel, Combinator, NativeFilter } from '../contracts/model.js';
import type { IRCompileContext, ModelInitContext } from '../contracts/model.js';
import { RelationResolver, ResourceAdapter, ScopeAttributeStore, ScopeResolver } from '../contracts/adapter.js';
import type { ScopeAttributeSchema } from '../contracts/adapter.js';
import { AuthzAdmin } from '../contracts/admin.js';
import { DecisionTap } from '../contracts/tap.js';
import { DecisionLog, DecisionTraceContext, PolicyHashSource } from '../contracts/decision-log.js';
import { DecisionLogTap } from './decision-log-tap.js';
import { isProduction } from './env.js';
import { AuthzDomains, AuthzService, ChangeBus, DecisionAudit, DecisionCache } from '../contracts/service.js';
import type { AccessSummary, AuthzChange, CheckInput, ExplainOptions } from '../contracts/service.js';
import { SYSTEM, UNATTENDED } from '../contracts/principal.js';
import type { Principal, ResourceRef, ResourceType } from '../contracts/principal.js';
import type { Permission, PermissionDef, PermissionRegistry } from '../contracts/permission.js';
import { FALSE } from '../contracts/filter.js';
import type { ResourceFilter } from '../contracts/filter.js';
import type { Decision } from '../contracts/decision.js';
import type { AccessPlan } from '../contracts/plan.js';
import { ConditionCompiler } from '../conditions/contracts.js';
import { Authorizer } from '../engine/authorizer.js';
import { PermissionRegistryImpl } from '../engine/registry.js';
import type { PermissionInput } from '../engine/registry.js';
import { validateBoot } from '../engine/validate.js';
import type { PermissionRefDecl, RelationRefDecl, ScopeRefDecl } from '../engine/validate.js';
import { configAt, readDomainConfig } from './config/domain-config.js';
import { AUTHZ_AUDIT_SERVICE_KEY, AUTHZ_BUS_SERVICE_KEY, AUTHZ_DECISION_LOG_SERVICE_KEY } from './config/defaults.js';
import type { DomainConfig } from './config/domain-config.js';
import { collectContributions } from './contributor.js';
import type { AuthzContribution } from './contributor.js';
import { pickNamed, resolveChain } from './di.js';
import { DefaultAuthzDomains } from './domains.js';
import { modelCatalog, resolveListedModels } from './listed-models.js';
import { AuthzClock } from './clock.js';
import { engineLog, thrownError } from './log.js';
import type { AuthzLog } from './log.js';
import { currentPrincipal, requestScope, runWithPrincipal } from './storage.js';
import { AccessChangeRouter } from './push.js';
import { isObject } from '../engine/internal/util.js';
// The default ChangeBus, DecisionAudit, DecisionCache and AuthzClock registrations.
import './bus.js';
import './audit.js';
import './cache.js';

interface Registration {
  readonly defs: readonly PermissionInput[];
  readonly source: string;
}

/** What a model registered in its init; replayed into every other domain that lists the model. */
interface ModelInit {
  readonly permissions: readonly (readonly PermissionInput[])[];
  readonly nativeFilters: readonly NativeFilter[];
  readonly relations: readonly RelationResolver[];
}

interface Booted {
  readonly name: string;
  readonly domains: DefaultAuthzDomains;
  readonly cfg: DomainConfig;
  /** The `disable` list of every level of the lineage, root first. */
  readonly disables: readonly (readonly string[])[];
  readonly registrations: readonly Registration[];
  readonly registry: PermissionRegistry;
  readonly models: readonly AuthorizationModel[];
  /** The models each level of the lineage activated through its `models` list, root first; a child reuses them as they are. */
  readonly levelModels: readonly (readonly AuthorizationModel[])[];
  /** Models this service holds a use of (DI disposes the ones it cached itself). */
  readonly used: readonly AuthorizationModel[];
  readonly authorizer: Authorizer;
  readonly audit: DecisionAudit | undefined;
  readonly admin: AuthzAdmin | undefined;
  /** Set only when `authz.hooks.check` is on, so a check without it never touches Hooks. */
  readonly hooks: Hooks | undefined;
  readonly cache: DecisionCache | undefined;
  readonly decisionLog: DecisionLogTap | undefined;
  readonly unsubscribe: (() => void) | undefined;
  /** Root only: the AccessChangeRouter subscription. */
  readonly stopPush: (() => void) | undefined;
}

// Once per model instance in the process; dropped when the last domain using the model releases it.
const inits = new WeakMap<AuthorizationModel, Promise<ModelInit>>();
// Services (booted or booting) that use a model; the last one to release it disposes it.
const users = new WeakMap<AuthorizationModel, Set<DefaultAuthzService>>();
// Every DecisionCache an Authorizer ever used: a rebuilt Authorizer must never adopt one (it may hold the old entries).
const usedCaches = new WeakSet<object>();

const describeError = (e: unknown): string => (e instanceof Error ? e.message : q(e));
const modelName = (m: unknown): string | undefined => (isObject(m) && typeof m.name === 'string' ? m.name : undefined);

@PerChildInstance()
@Injectable(AuthzService)
@Inject(Container)
export class DefaultAuthzService extends AuthzService {
  private booted: Booted | undefined;
  private name: string | undefined;
  private disposed = false;
  private domainsRef: DefaultAuthzDomains | undefined;
  /** The bus subscription while booting; the booted state owns it afterwards. */
  private bootSubscription: (() => void) | undefined;
  /** Tags of the changes published while booting, applied once the boot ends. */
  private buffered: (readonly string[])[] | undefined;
  private readonly log: AuthzLog = engineLog('authz');

  /** The whole authz tree: domain names may contain dots, so a domain's section is indexed (configAt), never read by a dotted path. */
  @Config('authz')
  protected Config: unknown;

  @Config('configuration.isProduction')
  protected IsProduction: boolean | undefined;

  constructor(private readonly container: IContainer) {
    super();
  }

  get domain(): string {
    return this.state().name;
  }

  async resolve(): Promise<void> {
    if (this.disposed) throw new AuthzConfigError(`AuthzService of domain ${q(this.name)} is disposed`);
    const claimed: AuthorizationModel[] = [];
    const fresh: AuthorizationModel[] = [];
    let state: Booted;
    try {
      state = await this.boot(claimed, fresh);
    } catch (e) {
      this.abandonBoot();
      await this.release(claimed, fresh);
      throw this.bootError(e);
    }
    this.booted = state;
    this.bootSubscription = undefined;
    const pending = this.buffered;
    this.buffered = undefined;
    await this.preparePolicy(state);
    if (this.disposed) {
      await this.dispose();
      throw new AuthzConfigError(`AuthzService of domain ${q(this.name)} was disposed while it booted`);
    }
    if (pending !== undefined && pending.length > 0) this.invalidate([...new Set(pending.flat())]);
    await super.resolve();
  }

  current(): Principal {
    this.state();
    return currentPrincipal();
  }

  /** @spinajs run-as */
  async runAs<T>(principal: Principal, reason: string, fn: () => Promise<T>): Promise<T> {
    const s = this.state();
    if (!isObject(principal)) throw new AuthzConfigError(`Authz domain ${q(s.name)}: runAs needs a principal object`);
    if (typeof reason !== 'string' || reason.trim() === '') throw new AuthzConfigError(`Authz domain ${q(s.name)}: runAs needs a non-empty reason`);
    if (typeof fn !== 'function') throw new AuthzConfigError(`Authz domain ${q(s.name)}: runAs needs a function to run`);
    if (s.cfg.audit.runAs && s.audit) this.record(s, { kind: 'runAs', principal: { type: principal.type, id: principal.id }, reason });
    return runWithPrincipal(principal, async () => {
      if (principal !== SYSTEM && principal !== UNATTENDED) await s.authorizer.preload(principal, requestScope());
      return fn();
    });
  }

  async check(req: CheckInput): Promise<Decision> {
    const s = this.state();
    return this.decide(s, this.withPrincipal(req));
  }

  async inspect(req: CheckInput): Promise<Decision> {
    const s = this.state();
    return s.authorizer.inspect(this.withPrincipal(req), requestScope());
  }

  async can(principal: Principal, permission: Permission, resource?: ResourceRef | object, subject?: unknown): Promise<boolean> {
    const s = this.state();
    return (await this.decide(s, input(principal, permission, resource, subject))).allowed;
  }

  async assert(principal: Principal, permission: Permission, resource?: ResourceRef | object, subject?: unknown): Promise<Decision> {
    const s = this.state();
    const decision = await this.decide(s, input(principal, permission, resource, subject));
    if (!decision.allowed) throw new AccessDenied(decision);
    return decision;
  }

  async checkMany(principal: Principal, permissions: readonly Permission[], resource?: ResourceRef | object): Promise<ReadonlyMap<Permission, Decision>> {
    return this.state().authorizer.checkMany(principal, permissions, resource, requestScope());
  }

  async checkAll(principal: Principal, requests: readonly { readonly permission: Permission; readonly resource: ResourceRef }[]): Promise<readonly Decision[]> {
    return this.state().authorizer.checkAll(principal, requests, requestScope());
  }

  async accessPlan(principal: Principal, permission: Permission, type: ResourceType, env?: Readonly<Record<string, unknown>>): Promise<AccessPlan> {
    return this.state().authorizer.accessPlan(principal, permission, type, env, requestScope());
  }

  async filter(principal: Principal, permission: Permission, type: ResourceType): Promise<ResourceFilter> {
    return this.state().authorizer.filter(principal, permission, type, requestScope());
  }

  filterNow(principal: Principal, permission: Permission, type: ResourceType): ResourceFilter | undefined {
    return this.state().authorizer.filterNow(principal, permission, type, requestScope());
  }

  async explain(req: CheckInput, options?: ExplainOptions): Promise<Decision> {
    const s = this.state();
    return s.authorizer.explain(this.withPrincipal(req), requestScope(), options);
  }

  async summary(principal: Principal, at?: ResourceRef): Promise<AccessSummary> {
    return this.state().authorizer.summary(principal, at, requestScope());
  }

  async ancestors(ref: ResourceRef): Promise<readonly ResourceRef[] | null> {
    return this.state().authorizer.ancestors(ref, requestScope());
  }

  async covers(holder: Principal, target: Principal, at?: ResourceRef): Promise<boolean> {
    return this.state().authorizer.covers(holder, target, at, requestScope());
  }

  audit(entry: Parameters<DecisionAudit['record']>[0]): void {
    const s = this.booted;
    if (!s) {
      this.log.warn({ domain: this.name, entryKind: entry.kind }, 'Authz domain ${domain}: a ${entryKind} audit entry is dropped, the service is not resolved or is disposed');
      return;
    }
    const off = (entry.kind === 'deny' && !s.cfg.audit.denials) || (entry.kind === 'runAs' && !s.cfg.audit.runAs) || (entry.kind === 'unscoped' && !s.cfg.audit.unscoped);
    if (s.audit && !off) this.record(s, entry);
  }

  async preload(principal: Principal): Promise<void> {
    return this.state().authorizer.preload(principal, requestScope());
  }

  invalidate(tags: readonly string[]): void {
    this.state().authorizer.invalidate(tags);
  }

  models(): readonly AuthorizationModel[] {
    return this.state().models;
  }

  irContext(model: AuthorizationModel): IRCompileContext {
    return Object.freeze({ config: this.modelConfig(model), permissions: this.state().registry });
  }

  admin(): AuthzAdmin {
    const s = this.state();
    if (!s.admin) throw new AuthzConfigError(`no AuthzAdmin is registered in domain ${q(s.name)}`);
    return s.admin;
  }

  async dispose(): Promise<void> {
    const s = this.booted;
    this.disposed = true;
    if (!s) {
      // Still booting: stop listening now, an init may never finish.
      this.dropSubscription();
      return;
    }
    this.booted = undefined;
    try {
      s.unsubscribe?.();
    } catch (e) {
      this.log.error({ error: thrownError(e), domain: s.name }, 'Authz domain ${domain}: unsubscribing from the change bus failed');
    }
    try {
      s.stopPush?.();
    } catch (e) {
      this.log.error({ error: thrownError(e), domain: s.name }, 'Authz domain ${domain}: stopping the access push router failed');
    }
    s.domains.detach(s.name, this);
    await s.decisionLog?.flush();
    await this.release(s.used, []);
  }

  /** The engine's decision (served from the decision cache when it can be), then the authz.check hook; the hook's answer is never stored. */
  private async decide(s: Booted, req: CheckInput): Promise<Decision> {
    const hooks = s.hooks;
    return s.authorizer.check(req, requestScope(), hooks ? (decision) => this.narrow(s, hooks, req, decision) : undefined);
  }

  private async narrow(s: Booted, hooks: Hooks, req: CheckInput, decision: Decision): Promise<Decision> {
    try {
      return await hooks.run('authz.check', { principal: req.principal, permission: decision.permission, resource: decision.resource }, async () => decision, { mutable: [] });
    } catch (e) {
      // A hook only narrows: a deny stays the engine's deny, with its reason.
      if (!decision.allowed) return decision;
      let code: string;
      if (e instanceof ActionRefused) code = `hook:${e.code}`;
      else if (e instanceof ActionHookFailed) code = 'hook_error';
      else throw e;
      if (s.audit && s.cfg.audit.denials) this.record(s, { kind: 'deny', principal: decision.principal, permission: decision.permission, resource: decision.resource, reason: code });
      return deniedByHook(decision, code);
    }
  }

  private async preparePolicy(s: Booted): Promise<void> {
    const policy = s.decisionLog?.policy;
    if (policy?.prepare === undefined) return;
    try {
      await policy.prepare(s.name, this);
    } catch (e) {
      this.log.error({ error: thrownError(e), domain: s.name }, "Authz domain ${domain}: the policy hash source failed to prepare; decision records carry policyHash 'unknown'");
    }
  }

  private modelConfig(model: AuthorizationModel): <T>(path: string, dflt?: T) => T {
    return <T>(path: string, dflt?: T): T => {
      const v = configAt(this.Config, [model.name, ...String(path).split('.')]);
      return (v === undefined ? dflt : v) as T;
    };
  }

  private state(): Booted {
    if (this.booted) return this.booted;
    throw new AuthzConfigError(this.disposed ? `AuthzService of domain ${q(this.name)} is disposed` : `AuthzService of domain ${this.name === undefined ? '<unknown>' : q(this.name)} is not resolved; await its resolve first`);
  }

  private withPrincipal(req: CheckInput): CheckInput {
    if (!isObject(req)) return req;
    // Only a request without any principal key (own or inherited) runs as current(); an explicit undefined meets the engine gate.
    return 'principal' in (req as object) ? req : { ...req, principal: this.current() };
  }

  private record(s: Booted, entry: Parameters<DecisionAudit['record']>[0]): void {
    const fail = (e: unknown) => this.log.error({ error: thrownError(e), domain: s.name, entryKind: entry.kind }, 'Authz domain ${domain}: audit of ${entryKind} failed');
    try {
      const r: unknown = s.audit!.record(entry);
      if (isObject(r) && typeof r.then === 'function') (r as unknown as Promise<void>).then(undefined, fail);
    } catch (e) {
      fail(e);
    }
  }

  private dropSubscription(): void {
    try {
      this.bootSubscription?.();
    } catch (e) {
      this.log.error({ error: thrownError(e), domain: this.name }, 'Authz domain ${domain}: unsubscribing from the change bus failed');
    }
    this.bootSubscription = undefined;
    this.buffered = undefined;
  }

  private abandonBoot(): void {
    this.dropSubscription();
    if (this.domainsRef && this.name !== undefined) this.domainsRef.detach(this.name, this);
  }

  private bootError(e: unknown): AuthzConfigError {
    const name = this.name;
    if (e instanceof AuthzConfigError && (name === undefined || e.message.includes(q(name)))) return e;
    return new AuthzConfigError(`Authz ${name === undefined ? 'service' : `domain ${q(name)}`} failed to boot: ${describeError(e)}`, { cause: e });
  }

  /**
   * Drops this service's use of the models (never DI-cached ones: DI disposes
   * those). A model no service uses any more is disposed when its init ran,
   * and is initialised again if a domain lists it later.
   */
  private async release(models: readonly AuthorizationModel[], fresh: readonly AuthorizationModel[]): Promise<void> {
    for (const model of models) {
      const set = users.get(model);
      if (!set?.delete(this) || set.size > 0) continue;
      users.delete(model);
      const initialised = inits.has(model) || fresh.includes(model);
      inits.delete(model);
      if (!initialised || typeof model.dispose !== 'function') continue;
      try {
        await model.dispose();
      } catch (e) {
        this.log.error({ error: thrownError(e), domain: this.name, model: model.name }, 'Authz domain ${domain}: model ${model} failed to dispose');
      }
    }
  }

  private async boot(claimed: AuthorizationModel[], fresh: AuthorizationModel[]): Promise<Booted> {
    const container = this.container;
    if (!isObject(container) || typeof container.resolve !== 'function') throw new AuthzConfigError('AuthzService needs the container it is resolved in');

    const domains: unknown = await container.resolve(AuthzDomains);
    if (!(domains instanceof DefaultAuthzDomains)) throw new AuthzConfigError('AuthzService needs DefaultAuthzDomains as the AuthzDomains singleton');
    this.domainsRef = domains;
    const id = domains.enter(container, this);
    if (!id) throw new AuthzConfigError('This container is not an authz domain; create it with AuthzDomains.create');
    const name = id.name;
    this.name = name;
    const where = `Authz domain ${q(name)}`;

    let parent: Booted | undefined;
    if (id.parent !== undefined) {
      const svc = await domains.service(id.parent);
      if (!(svc instanceof DefaultAuthzService) || !svc.booted) throw new AuthzConfigError(`${where}: parent domain ${q(id.parent)} has no booted DefaultAuthzService`);
      parent = svc.booted;
    }

    // @Config reads only a resolved Configuration, and a domain container may register its own.
    await container.resolve(Configuration);
    const lineage = domains.lineage(name);
    const cfg = readDomainConfig(this.Config, lineage);
    const disables = [...(parent?.disables ?? []), cfg.disable];
    const levels = lineage.map((n) => domains.container(n));

    const audit = await pickNamed(container, DecisionAudit, cfg.audit.service, AUTHZ_AUDIT_SERVICE_KEY, where);
    const bus = await pickNamed(container, ChangeBus, cfg.bus.service, AUTHZ_BUS_SERVICE_KEY, where);
    // Subscribed before the models init, so a change published meanwhile is applied once the boot ends.
    if (bus) {
      this.buffered = [];
      const off: unknown = bus.subscribe((change) => this.onChange(change));
      if (typeof off !== 'function') throw new AuthzConfigError(`${where}: ChangeBus.subscribe did not return an unsubscribe function`);
      this.bootSubscription = off as () => void;
    } else {
      this.log.warn({ domain: name }, 'Authz domain ${domain}: no ChangeBus is registered; published changes will not reach this domain');
    }

    // Entry i of getTypesChain is the registration of element i of the Array.chainOf resolve.
    const owners = <T>(token: Class<T>) => container.Registry.getTypesChain(token).map((e) => e.container);
    const chain = <T>(token: Class<T>): Promise<T[]> => resolveChain(container, token);
    const adapterOwners = owners(ResourceAdapter);
    const adapters = await chain(ResourceAdapter);
    if (adapterOwners.length !== adapters.length) throw new AuthzConfigError(`${where}: the DI chain changed while it was resolved`);
    const scopeResolvers = await chain(ScopeResolver);
    const chainRelations = await chain(RelationResolver);
    const chainFilters = await chain(NativeFilter);
    const combinators = await chain(Combinator);
    const taps = await chain(DecisionTap);
    const decisionLog = await this.decisionLogTap(container, cfg, name, where);
    if (decisionLog) taps.push(decisionLog);

    // Registered under AuthorizationModel means available; only a `models` list activates. The ancestors' lists come
    // from their boots, so their models are neither resolved nor initialised again here.
    const modelsKey = parent === undefined ? 'authz.models' : `authz.domains.${name}.models`;
    const listed = cfg.models === undefined ? [] : await resolveListedModels(container, cfg.models, modelsKey, where);
    const levelModels: (readonly AuthorizationModel[])[] = [...(parent?.levelModels ?? []), listed];
    const models = mergeModels(levelModels, disables, (model) => this.log.warn({ domain: name, model }, 'Authz domain ${domain}: disable lists ${model}, which no ancestor domain activates'));
    if (parent === undefined && cfg.models === undefined) {
      const registered = [...modelCatalog(container).keys()].sort();
      if (registered.length > 0) this.log.warn({ domain: name, registered: registered.join(', ') }, 'Authz domain ${domain}: authz.models is not set, so no model is active and every check denies; registered models: ${registered}');
    }
    for (const [i, model] of models.entries()) {
      if (!isObject(model) || typeof model.init !== 'function') throw new AuthzConfigError(`${where}: models[${i}] (${q(modelName(model))}) is not an AuthorizationModel`);
    }
    const diManaged = models.filter((m) => m instanceof Service && levels.some((c) => c.isCached(m)));
    for (const model of models) {
      if (diManaged.includes(model) || claimed.includes(model)) continue;
      let set = users.get(model);
      if (!set) users.set(model, (set = new Set()));
      set.add(this);
      claimed.push(model);
    }

    const registry = new PermissionRegistryImpl();
    const registrations: Registration[] = [];
    // Kept for the children's replay, so a later change to the caller's arrays cannot alter it.
    const register = (defs: readonly PermissionInput[], source: string): readonly PermissionInput[] => {
      const copy = deepFreeze(structuredClone(defs));
      registry.register(copy, source);
      registrations.push({ defs: copy, source });
      return copy;
    };
    const step = <T>(what: string, fn: () => T): T => {
      try {
        return fn();
      } catch (e) {
        throw new AuthzConfigError(`${where}: ${what}: ${describeError(e)}`, { cause: e });
      }
    };

    for (const r of parent?.registrations ?? []) step(`copying permissions from ${q(id.parent)}`, () => register(r.defs, r.source));
    step('authz permissions config', () =>
      register(
        Object.entries(cfg.permissions).map(([permission, def]) => ({ ...def, name: permission })),
        'config',
      ),
    );
    const own = container;
    for (const [i, adapter] of adapters.entries()) {
      if (adapterOwners[i] !== own || !isObject(adapter) || typeof adapter.permissions !== 'function') continue;
      step(`permissions of adapter ${q(adapter.kind)}`, () => register(adapter.permissions!(), `adapter:${adapter.kind}`));
    }

    const modelRelations: RelationResolver[] = [];
    const modelFilters: NativeFilter[] = [];
    for (const model of models) {
      const record = await this.initModel(where, name, container, model, registry, register, fresh);
      modelRelations.push(...record.relations);
      modelFilters.push(...record.nativeFilters);
    }

    step('permission registry', () => registry.freeze());

    const contributions = await collectContributions(container, name, where);
    const contributed = <K extends keyof AuthzContribution>(key: K): NonNullable<AuthzContribution[K]>[number][] => contributions.flatMap((c) => (c[key] ?? []) as NonNullable<AuthzContribution[K]>[number][]);
    const permissionRefs: PermissionRefDecl[] = contributed('permissionRefs');
    const relationRefs: RelationRefDecl[] = contributed('relationRefs');
    const scopeRefs: ScopeRefDecl[] = contributed('scopeRefs');
    const joinTypes: ResourceType[] = contributed('joinTypes');
    const schemas: ScopeAttributeSchema[] = contributed('scopeAttributeSchemas');
    const listTypes: ResourceType[] | undefined = contributions.some((c) => c.listTypes !== undefined) ? contributed('listTypes') : undefined;

    const relations = [...new Set([...chainRelations, ...modelRelations])];
    const nativeFilters = [...new Set([...chainFilters, ...modelFilters])];
    const { unrouted } = validateBoot({
      domain: name,
      models,
      registry,
      combine: cfg.combine,
      // validateBoot adds the built-in algorithms itself.
      combinators: combinators.map((c) => (isObject(c) ? c.name : c) as string),
      adapters,
      scopeResolvers,
      relations,
      nativeFilters,
      permissionRefs,
      relationRefs,
      scopeRefs,
      joinTypes,
      ...(listTypes ? { listTypes } : {}),
    });
    for (const model of unrouted) this.log.warn({ domain: name, model }, 'domain ${domain}, model ${model}: no combine entry routes this model');

    const store = (await container.resolveOptional(ScopeAttributeStore)) as ScopeAttributeStore | undefined;
    const conditions = (await container.resolveOptional(ConditionCompiler)) as ConditionCompiler | undefined;
    const admin = (await container.resolveOptional(AuthzAdmin)) as AuthzAdmin | undefined;
    const hooks = configAt(this.Config, ['hooks', 'check']) === true ? await container.resolve<Hooks>(Hooks) : undefined;
    const clock = (await container.resolve(AuthzClock)) as unknown;
    if (!isObject(clock) || typeof clock.now !== 'function') throw new AuthzConfigError(`${where}: the resolved AuthzClock has no now()`);
    const now = () => (clock as unknown as AuthzClock).now();

    let cache: DecisionCache | undefined;
    // maxEntries 0 means no L2 (LruDecisionCache needs at least one entry).
    if (cfg.cache.maxEntries > 0) {
      cache = (await container.resolve(DecisionCache, [{ maxEntries: cfg.cache.maxEntries, clock: now }])) as DecisionCache;
      if (isObject(cache) && usedCaches.has(cache)) throw new AuthzConfigError(`${where}: the resolved DecisionCache was already used by an Authorizer; register DecisionCache as a factory so each domain gets a fresh one`);
    }

    const authorizer = new Authorizer({
      domain: name,
      models,
      registry,
      combine: cfg.combine,
      combinators,
      adapters,
      scopeResolvers,
      relations,
      nativeFilters,
      scopeAttributes: store ? { schemas, store } : { schemas },
      ...(conditions ? { conditions } : {}),
      ...(cache ? { cache } : {}),
      ...(audit ? { audit } : {}),
      ...(taps.length > 0 ? { taps } : {}),
      clock: now,
      log: this.log,
      config: {
        modelTimeoutMs: cfg.engine.modelTimeoutMs,
        maxDelegation: cfg.engine.maxDelegation,
        neverRead: cfg.fields.neverRead,
        explain: cfg.engine.explain,
        cacheTtlSeconds: cfg.cache.ttlSeconds,
        auditDenials: cfg.audit.denials,
        companions: cfg.principals.companions,
      },
    });

    // Before attach, so a bad configured domain fails the root boot instead of a later request.
    if (parent === undefined) domains.createConfigured();
    if (this.disposed) throw new AuthzConfigError(`${where}: the service was disposed while it booted`);
    if (domains.describe(container)?.name !== name || !domains.attach(name, this, { config: cfg, audit, bus, clock: clock as unknown as AuthzClock })) throw new AuthzConfigError(`${where}: the domain was disposed while it booted`);
    if (cache) usedCaches.add(cache);
    // Every domain's admin publishes to the bus root subscribes to, so one router at root pushes each change once.
    const stopPush = parent === undefined && bus ? ((await container.resolve(AccessChangeRouter)) as AccessChangeRouter).start(bus, container) : undefined;

    return Object.freeze({
      name,
      domains,
      cfg,
      disables: Object.freeze(disables),
      registrations: Object.freeze(registrations),
      registry,
      models: Object.freeze([...models]),
      levelModels: Object.freeze(levelModels.map((l) => Object.freeze([...l]))),
      used: Object.freeze([...claimed]),
      authorizer,
      audit,
      admin,
      hooks,
      cache,
      decisionLog,
      unsubscribe: this.bootSubscription,
      stopPush,
    });
  }

  /** A DecisionLogTap while authz.decisionLog.mode is not off and a DecisionLog is registered; without one no tap records reads. */
  private async decisionLogTap(container: IContainer, cfg: DomainConfig, domain: string, where: string): Promise<DecisionLogTap | undefined> {
    const c = cfg.decisionLog;
    if (c.mode === 'off') return undefined;
    const sink = await pickNamed(container, DecisionLog, c.service, AUTHZ_DECISION_LOG_SERVICE_KEY, where);
    if (!sink) return undefined;
    const policy = await container.resolveOptional(PolicyHashSource);
    const trace = await container.resolveOptional(DecisionTraceContext);
    return new DecisionLogTap({ domain, sink, mode: c.mode, allowSampleRate: c.allowSampleRate, captureInputs: c.captureInputs ?? !isProduction(this.IsProduction), batch: c.batch, ...(policy ? { policy } : {}), ...(trace ? { trace } : {}), log: this.log });
  }

  private async initModel(where: string, domain: string, container: IContainer, model: AuthorizationModel, registry: PermissionRegistryImpl, register: (defs: readonly PermissionInput[], source: string) => readonly PermissionInput[], fresh: AuthorizationModel[]): Promise<ModelInit> {
    const source = `model:${model.name}`;
    const existing = inits.get(model);
    if (existing) {
      let record: ModelInit;
      try {
        record = await existing;
      } catch (e) {
        throw new AuthzConfigError(`${where}: model ${q(model.name)} failed to init in another domain: ${describeError(e)}`, { cause: e });
      }
      try {
        for (const defs of record.permissions) register(defs, source);
      } catch (e) {
        throw new AuthzConfigError(`${where}: permissions of model ${q(model.name)}: ${describeError(e)}`, { cause: e });
      }
      return record;
    }

    const permissions: (readonly PermissionInput[])[] = [];
    const nativeFilters: NativeFilter[] = [];
    const relations: RelationResolver[] = [];
    let open = true;
    const closed = (what: string) => {
      if (!open) throw new AuthzConfigError(`${where}: model ${q(model.name)} called ${what} after its init finished`);
    };
    const ctx: ModelInitContext = Object.freeze({
      domain,
      container,
      permissions: registry,
      config: this.modelConfig(model),
      registerPermissions(defs: readonly Omit<PermissionDef, 'source'>[]) {
        closed('registerPermissions');
        permissions.push(register(defs, source));
      },
      registerNativeFilter(f: NativeFilter) {
        closed('registerNativeFilter');
        nativeFilters.push(f);
      },
      registerRelation(r: RelationResolver) {
        closed('registerRelation');
        relations.push(r);
      },
    });
    const run = (async (): Promise<ModelInit> => {
      try {
        await model.init(ctx);
      } finally {
        open = false;
      }
      return Object.freeze({ permissions, nativeFilters: Object.freeze(nativeFilters), relations: Object.freeze(relations) });
    })();
    inits.set(model, run);
    fresh.push(model);
    try {
      return await run;
    } catch (e) {
      if (inits.get(model) === run) inits.delete(model);
      throw new AuthzConfigError(`${where}: model ${q(model.name)} failed to init: ${describeError(e)}`, { cause: e });
    }
  }

  private onChange(change: AuthzChange): void {
    const domains = this.domainsRef;
    const name = this.name;
    if (!domains || name === undefined) return;
    try {
      let tags: readonly string[];
      if (!isObject(change)) tags = ['*'];
      else if (!domains.affects(change.domain, name)) return;
      else tags = Array.isArray(change.tags) ? change.tags : ['*'];
      if (this.booted) this.invalidate(tags);
      // Copied: the publisher may reuse its array before the boot ends.
      else this.buffered?.push([...tags]);
    } catch (e) {
      this.log.error({ error: thrownError(e), domain: name }, 'Authz domain ${domain}: applying a published change failed');
    }
  }
}

function deniedByHook(d: Decision, code: string): Decision {
  const { validUntil: _validUntil, ...rest } = d;
  return Object.freeze({ ...rest, allowed: false, residual: FALSE, fields: Object.freeze({ read: [], write: [] }), reason: Object.freeze({ code }) });
}

function input(principal: Principal, permission: Permission, resource?: ResourceRef | object, subject?: unknown): CheckInput {
  return {
    principal,
    permission,
    ...(resource === undefined ? {} : { resource }),
    ...(subject === undefined ? {} : { subject }),
  };
}

/**
 * Level by level, root first: drop the names the level disables, then add the
 * level's own models; one whose name an ancestor level placed replaces it in
 * place, a second one of a name within the level is kept for rule 2.
 */
function mergeModels(levels: readonly (readonly AuthorizationModel[])[], disables: readonly (readonly string[])[], warnUnknownDisable: (model: string) => void): AuthorizationModel[] {
  let list: { model: AuthorizationModel; level: number }[] = [];
  for (let level = 0; level < levels.length; level++) {
    const disabled = new Set(disables[level] ?? []);
    // A misspelt name would leave on a model the operator meant to turn off.
    for (const name of disabled) {
      if (!list.some((e) => modelName(e.model) === name)) warnUnknownDisable(name);
    }
    list = list.filter((e) => {
      const n = modelName(e.model);
      return n === undefined || !disabled.has(n);
    });
    for (const model of levels[level]) {
      const n = modelName(model);
      const at = n === undefined ? -1 : list.findIndex((e) => e.level < level && modelName(e.model) === n);
      if (at >= 0) list[at] = { model, level };
      else list.push({ model, level });
    }
  }
  return list.map((e) => e.model);
}
