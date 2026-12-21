import { Autoinject, Container, Injectable, NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { InvalidArgument } from '@spinajs/exceptions';
import { RouteMiddleware } from '@spinajs/http';
import type { IController, IMiddlewareContext, IMiddlewareDescriptor, IRoute, MiddlewareStage } from '@spinajs/http';
import { TENANCY_DEFAULTS, TenantUnavailable, allTenantsScope, applyTenantScope, tenantScopeOf } from '@spinajs/tenancy';
import type { TenantRecord, TenantResolver, TenantScope } from '@spinajs/tenancy';
import type { Principal } from '@spinajs/principal';
import { resolveTenant } from './admission.js';
import { TenantRefused } from './refusal.js';
import { tenantResolvers } from './resolvers.js';
import { assertCredentialTenant } from './credential.js';
import { httpSource } from './source.js';
import { principalsOf } from './principals.js';
import './storage.js';

/** What a route says about its tenancy; `@TenantRoute()`, `@NoTenant()` and `@AllTenants(reason)` write it. */
export type TenantRouteDeclaration = { readonly tenancy: 'required' } | { readonly tenancy: 'none' } | { readonly tenancy: 'all'; readonly reason: string };

const REQUIRED: TenantRouteDeclaration = { tenancy: 'required' };

const field = (value: unknown, key: string): unknown => (value !== null && typeof value === 'object' ? (Reflect.get(value, key) as unknown) : undefined);

// A declaration no decorator wrote (a hand-written mount, a configuration entry) fails the route registration here.
function checkDeclaration(declaration: unknown): void {
  const tenancy = field(declaration, 'tenancy');
  if (tenancy !== 'required' && tenancy !== 'none' && tenancy !== 'all') {
    throw new InvalidArgument(`TenantMiddleware: tenancy is 'required', 'none' or 'all', got ${JSON.stringify(declaration) ?? String(declaration)}`, 'tenancy');
  }
  const reason = field(declaration, 'reason');
  if (tenancy === 'all' && (typeof reason !== 'string' || reason.trim() === '')) {
    throw new InvalidArgument('@AllTenants needs a reason', 'reason');
  }
}

const refusalStatus = (unknownTenant: number): 403 | 404 => (unknownTenant === 403 ? 403 : 404);

// A credential made for one tenant never acts across tenants, even on a route whose policy is too broad.
function oneTenantCredential(principals: readonly Principal[]): TenantUnavailable | undefined {
  const principal = principals.find((p) => p.authn?.tenant !== undefined && p.authn.tenant !== '*');
  const facts = principal?.authn;
  if (principal === undefined || facts?.tenant === undefined) return undefined;
  const credential = facts.sessionHandle !== undefined ? 'session' : `${facts.strategy} credential`;
  return new TenantUnavailable('forbidden', `the ${credential} of ${principal.type}:${principal.id} is bound to tenant "${facts.tenant}"; a cross-tenant route admits only one bound to all tenants or to none`);
}

function declaredOn(middlewares: readonly IMiddlewareDescriptor[] | undefined): unknown {
  const own = (middlewares ?? []).filter((m) => m.Type === TenantMiddleware);
  if (own.length === 0) return undefined;
  const declaration: unknown = own[own.length - 1].Options[0];
  return declaration ?? REQUIRED;
}

// A route's own declaration wins over its controller's.
const declared = (route: IRoute, controller: IController): unknown => declaredOn(route.Middlewares) ?? declaredOn(controller.Descriptor.Middlewares);

/**
 * Establishes the tenant scope of a request before the policy gate. Mounted on every route by
 * `http.routes.middlewares: ['TenantMiddleware']`, where a tenant is then required, or by a decorator.
 */
@NewInstance()
@Injectable(RouteMiddleware)
export class TenantMiddleware extends RouteMiddleware {
  public override readonly Stage: MiddlewareStage = 'beforePolicy';

  @Autoinject(Container)
  protected Container: IContainer;

  @Config('tenancy.http.resolvers', { defaultValue: TENANCY_DEFAULTS.http.resolvers })
  protected ResolverNames: readonly string[];

  @Config('tenancy.http.unknownTenant', { defaultValue: TENANCY_DEFAULTS.http.unknownTenant })
  protected UnknownTenant: number;

  @Config('tenancy.http.optionalControllers', { defaultValue: TENANCY_DEFAULTS.http.optionalControllers })
  protected OptionalControllers: readonly string[];

  protected Resolvers: TenantResolver[] = [];

  /** Whether a request that names no tenant passes, with no scope. */
  protected Optional = false;

  constructor(public readonly declaration: TenantRouteDeclaration = REQUIRED) {
    super();
    checkDeclaration(declaration);
  }

  public async resolve(): Promise<void> {
    if (this.declaration.tenancy === 'required') {
      this.Resolvers = await tenantResolvers(this.ResolverNames, this.Container);
    }
    await super.resolve();
  }

  // The instance of a declaration that lost is not mounted.
  public override isEnabled(route: IRoute, controller: IController): boolean {
    const effective = declared(route, controller);
    return effective === undefined || effective === this.declaration;
  }

  // Only a route that nothing declares: @TenantRoute() keeps requiring a tenant on a listed controller too.
  public override onRegister(route: IRoute, _path: string, controller: IController): void {
    this.Optional = declared(route, controller) === undefined && this.OptionalControllers.includes(controller.constructor.name);
  }

  // The action, onAfter and onFinish run with req.storage as their store, and authz's AccessPolicy enters it too:
  // a scope written here is the scope of everything after this middleware.
  public async onBefore(ctx: IMiddlewareContext): Promise<void> {
    applyTenantScope(ctx.storage, await this.scopeOf(ctx));
  }

  protected async scopeOf(ctx: IMiddlewareContext): Promise<TenantScope | undefined> {
    const declaration = this.declaration;
    if (declaration.tenancy === 'none') return undefined;
    if (declaration.tenancy === 'all') {
      const refusal = oneTenantCredential(principalsOf(ctx.storage));
      if (refusal) throw new TenantRefused(refusalStatus(this.UnknownTenant), refusal);
      return allTenantsScope(declaration.reason);
    }
    if (!this.Optional) return tenantScopeOf(await this.admit(ctx));
    const tenant = await this.admitNamed(ctx);
    return tenant && tenantScopeOf(tenant);
  }

  /** The tenant the request names, admitted; refuses a request that names none. */
  protected async admit(ctx: IMiddlewareContext): Promise<TenantRecord> {
    const tenant = await this.admitNamed(ctx);
    if (tenant) return tenant;
    throw new TenantRefused(refusalStatus(this.UnknownTenant), new TenantUnavailable('unknown', 'the request names no tenant'));
  }

  /** The tenant the request names, admitted; undefined when it names none. */
  protected async admitNamed(ctx: IMiddlewareContext): Promise<TenantRecord | undefined> {
    try {
      const source = httpSource(ctx);
      const tenant = await resolveTenant(this.Resolvers, source, this.Container);
      if (tenant) {
        for (const principal of principalsOf(ctx.storage)) assertCredentialTenant(principal, tenant.id);
      }
      return tenant;
    } catch (err) {
      if (err instanceof TenantUnavailable) throw new TenantRefused(refusalStatus(this.UnknownTenant), err);
      throw err;
    }
  }
}
