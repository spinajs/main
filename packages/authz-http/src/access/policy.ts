import { DI, NewInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { AccessDenied, AuthzConfigError, AuthzDomains, DEFAULT_DENY_PRIORITY, FALSE, GLOBAL, ResourceAdapter, Unauthenticated, authzStorage, isProduction, parsePermission, DefaultAuthzDomains } from '@spinajs/authz';
import type { AuthzService, Decision, DenyReason, Permission, Principal, ResourceRef } from '@spinajs/authz';
import { InvalidArgument } from '@spinajs/exceptions';
import { BasePolicy, withProblemFields } from '@spinajs/http';
import type { IController, IRoute, Request } from '@spinajs/http';

import { domainConfig } from '../domains.js';
import { routeAccess, routeDomain } from './descriptor.js';
import { resolveAuthzDomain } from './domain-resolver.js';
import { UnloadedModel } from './extractors.js';
import type { IAccessRule } from './descriptor.js';
import '../storage.js';

export type AccessScope = 'route' | 'class';

/** 401 body: `{ error: 'unauthenticated', message }`. */
export function unauthenticated(message: string): Unauthenticated {
  return withProblemFields(new Unauthenticated(message), { error: 'unauthenticated' });
}

/** The reason as the 403 body shows it: its payload without the ordering keys (design §11.2). */
export function publicReason(reason: DenyReason | undefined): Omit<DenyReason, 'priority' | 'sortKey'> | undefined {
  if (!reason) return undefined;
  const { priority: _priority, sortKey: _sortKey, ...rest } = reason;
  return rest;
}

/** AccessDenied whose enumerable props are the 403 body `{ error, permission, resource, reason, trace? }`; http spreads them into the response. */
export function forbidden(decision: Decision, trace?: unknown): AccessDenied {
  const body: Record<string, unknown> = { error: 'forbidden', permission: decision.permission, resource: decision.resource };
  const reason = publicReason(decision.reason);
  if (reason) body.reason = reason;
  if (trace !== undefined) body.trace = trace;
  // Set while a decision log is registered: the id support asks for, which leaks nothing.
  if (decision.id !== undefined) body.decisionId = decision.id;
  return withProblemFields(new AccessDenied(decision), body);
}

/** The check of the explain permission; only an unconditional grant holds it, since nothing on the explain paths would enforce a residual. */
export async function holdsExplain(authz: AuthzService, principal: Principal, permission: Permission): Promise<{ readonly held: boolean; readonly decision: Decision }> {
  const decision = await authz.check({ principal, permission, resource: { type: parsePermission(permission).resource } });
  return { held: decision.allowed && decision.residual.op === 'true', decision };
}

const isRef = (v: unknown): v is ResourceRef => typeof v === 'object' && v !== null && typeof (v as ResourceRef).type === 'string' && Object.keys(v).every((k) => k === 'type' || k === 'id');

/**
 * Decides the `@Access` of its scope (design §11.2), read from the controller's descriptor at
 * request time: a request without a principal, or with an unauthenticated one on a route without
 * `@AllowAnonymous`, is refused 401; several permissions mean any of them; a denial throws a 403
 * with `{ error, permission, resource, reason }`. The domain is the one the registered `AuthzDomainResolver`
 * names for the request; the rule's own, else root, is its fallback. A conditional allow on a resource with
 * an id is settled against the row the domain's adapter loads, and on `$global`, where nothing can apply it, it is
 * refused, unless the rule says `conditional: 'action'`.
 * The allowing decision of the route's own `@Access` (else the class's) goes to `req.storage.AuthzDecision`.
 */
@NewInstance()
export class AccessPolicy extends BasePolicy {
  @Config('authz.http.explainRoute.permission')
  protected ExplainPermission: Permission;

  @Config('authz')
  protected Authz: unknown;

  @Config('configuration.isProduction')
  protected IsProduction: boolean | undefined;

  constructor(public readonly scope: AccessScope) {
    super();
  }

  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: Request, route: IRoute, controller: IController): Promise<void> {
    const access = routeAccess(controller, route.Method);
    const rule = this.scope === 'route' ? access.route : access.controller;
    if (!rule) {
      throw new AuthzConfigError(`AccessPolicy on ${controller.constructor.name}.${String(route.Method)} finds no ${this.scope} @Access`);
    }

    const unfiltered = access.unfilteredInput !== undefined ? { unfilteredInput: access.unfilteredInput } : {};
    // Before the refusals: another @Policy group may still admit the request, and its body keeps this filter.
    req.storage.AuthzHttpRoute ??= { domain: routeDomain(access), ...unfiltered };

    const principal = req.storage.Principal;
    if (!principal) {
      throw unauthenticated('this route needs a principal');
    }
    if (!principal.authenticated && !access.anonymous) {
      throw unauthenticated('this route needs an authenticated principal');
    }

    const domain = await resolveAuthzDomain(req, rule.options.domain ?? 'root');
    req.storage.AuthzHttpRoute = { domain: await resolveAuthzDomain(req, routeDomain(access)), ...unfiltered };
    const authz = await (await this.domains()).service(domain);
    const extractor = rule.options.resource;
    // In the request's store: a scope a route middleware wrote there (the tenant of tenancy-http) is what the extractor reads.
    const extracted = extractor ? await this.inStore(req, async () => extractor(req)) : undefined;
    if (rule.options.resource && (extracted === null || extracted === undefined)) {
      throw new InvalidArgument(`the resource extractor of ${controller.constructor.name}.${String(route.Method)} found no resource`, 'resource');
    }
    const resource = extracted instanceof UnloadedModel ? await this.refOf(domain, extracted.instance) : extracted;
    const decision = await this.inStore(req, () => this.decide(authz, domain, rule, principal, resource));

    if (!decision.allowed) {
      throw forbidden(decision, await this.inStore(req, () => this.trace(authz, domain, principal, decision)));
    }
    if (rule === (access.route ?? access.controller)) {
      req.storage.AuthzDecision = decision;
    }
  }

  // Not injected: @spinajs/telemetry builds this policy with `new`.
  protected async domains(): Promise<AuthzDomains> {
    return (await DI.resolve(AuthzDomains)) as AuthzDomains;
  }

  /** In the request's store, so the checks share its per-request cache with the action's. */
  protected inStore<T>(req: Request, fn: () => Promise<T>): Promise<T> {
    return authzStorage().run(req.storage as unknown as Record<string, unknown>, fn);
  }

  protected async decide(authz: AuthzService, domain: string, rule: IAccessRule, principal: Principal, resource: ResourceRef | object | undefined): Promise<Decision> {
    let denied: Decision | undefined;
    let subject: Promise<unknown> | undefined;
    const settles = (rule.options.conditional ?? 'load') === 'load';

    for (const permission of rule.permissions) {
      let decision = await authz.check({ principal, permission, resource: resource ?? { type: parsePermission(permission).resource } });

      const conditional = decision.allowed && decision.residual.op !== 'true' && settles;
      // A type-level allow keeps its residual: the action's `.accessible()` applies it to the list.
      if (conditional && decision.resource.id !== undefined) {
        subject ??= this.load(domain, decision.resource);
        const row = await subject;
        // The allow's id names its own decision-log record, not this denial.
        const { id: _allowId, ...allow } = decision;
        decision = row === null ? Object.freeze({ ...allow, allowed: false, residual: FALSE, reason: { code: 'unknown_resource' } }) : await authz.check({ principal, permission, resource: decision.resource, subject: row });
      } else if (conditional && decision.resource.type === GLOBAL.type) {
        // Nothing loads or lists $global, so its residual would be dropped.
        const { id: _allowId, ...allow } = decision;
        decision = Object.freeze({ ...allow, allowed: false, residual: FALSE, reason: { code: 'needs_subject', priority: DEFAULT_DENY_PRIORITY.needs_subject } });
      }

      if (decision.allowed) {
        return decision;
      }
      denied ??= decision;
    }

    return denied!;
  }

  /**
   * The ref the domain's adapter gives an unloaded `fromModel` instance. The instance itself must not
   * reach the engine, which would read its default field values as the row.
   */
  protected async refOf(domain: string, instance: object): Promise<ResourceRef> {
    const adapters = [...(await (await this.domains()).container(domain).resolve(Array.chainOf(ResourceAdapter)))] as ResourceAdapter[];
    const adapter = adapters.find((a) => a.accepts(instance));
    if (!adapter) throw new AuthzConfigError(`no ResourceAdapter of domain ${domain} accepts ${instance.constructor.name}`);
    return adapter.refOf(instance);
  }

  /** The row of `ref` from the first adapter of the domain that serves its type and can load; null when none can or the row is missing. */
  protected async load(domain: string, ref: ResourceRef): Promise<unknown> {
    if (!isRef(ref) || ref.id === undefined) return null;
    const adapters = [...(await (await this.domains()).container(domain).resolve(Array.chainOf(ResourceAdapter)))] as ResourceAdapter[];
    const adapter = adapters.find((a) => typeof a.load === 'function' && a.types.includes(ref.type));
    return adapter ? ((await adapter.load!(ref)) ?? null) : null;
  }

  /**
   * The trace of a denial, outside production only, while the domain's `engine.explain` is on and
   * the caller holds the explain permission (`authz.http.explainRoute.permission`, B23, B41).
   */
  protected async trace(authz: AuthzService, domain: string, principal: Principal, denied: Decision): Promise<unknown> {
    if (isProduction(this.IsProduction)) return undefined;

    const domains = await this.domains();
    if (!(domains instanceof DefaultAuthzDomains)) return undefined;
    if (domainConfig(this.Authz, domains, domain).engine.explain !== true) return undefined;

    // A permission that never went through the schema (unset, malformed) must stay a denial, not a 500.
    const explain = await holdsExplain(authz, principal, this.ExplainPermission).catch(() => undefined);
    if (!explain?.held) return undefined;

    return (await authz.explain({ principal, permission: denied.permission, resource: denied.resource })).trace;
  }
}
