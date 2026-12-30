import { CacheScope } from '@spinajs/cache';
import { Autoinject, Container, Injectable, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { CacheControl, IdempotencyScopePart, ParameterType, RouteType } from '@spinajs/http';
import type { IController, IRoute, IRouteParameter, RouteMiddleware } from '@spinajs/http';
import { asPlainObject, isNonEmptyString } from '@spinajs/util';
import type { ResolvedResponseCacheOptions, ResponseCacheScope } from './options.js';
import { repliesPerPrincipal } from './route-support.js';

// onFinish too: like onAfter it runs only for a middleware the chain entered, so a hit skips it
const HOOKS = ['onBefore', 'onAfter', 'onFinish', 'onAround'] as const;

// Route arguments whose value the key holds: the URL as sent, Accept, the container. Every other one, an application's
// own resolver included, is refused on a wider scope: the key cannot tell whether it differs per caller.
const KEYED_ARGUMENTS: ReadonlySet<string> = new Set([ParameterType.FromQuery, ParameterType.QueryField, ParameterType.FromParams, ParameterType.ParamField, ParameterType.FromDi, ParameterType.RequestType]);
const HEADER_ARGUMENTS: ReadonlyMap<string, readonly string[]> = new Map([
  [ParameterType.FromCookie, ['cookie']],
  [ParameterType.UserAgent, ['user-agent']],
  [ParameterType.Referer, ['referer', 'referrer']],
]);
const REQUEST_OBJECTS: ReadonlySet<string> = new Set([ParameterType.Req, ParameterType.Res]);
const REQ: string = ParameterType.Req;
const DECLARE = 'or take what it reads as @Query, @Param or @Header arguments';
const FROM_HEADER: string = ParameterType.FromHeader;

/** Whether a route may be cached with the options of its `@ResponseCache`. Keeps nothing: a middleware asks for its own route. */
@Injectable()
@PerChildInstance()
export class ResponseCacheRules {
  @Autoinject(Container)
  protected Container!: IContainer;

  /**
   * What the registration can tell: throws InvalidArgument for a route `own` must not cache. The middlewares of
   * `http.routes.middlewares` are not known here; `refusalToServe` sees them.
   */
  public checkRoute(own: RouteMiddleware, route: IRoute, at: string, controller: IController, options: ResolvedResponseCacheOptions): void {
    if (route.Type !== RouteType.GET && route.Type !== RouteType.HEAD) {
      throw new InvalidArgument(`${at}: @ResponseCache caches GET and HEAD routes, not a ${String(route.Type).toUpperCase()} route`);
    }
    const entry = route.Middlewares.findIndex((m) => m.Type === own.constructor);
    if (route.Middlewares.some((m, i) => m.Type === CacheControl && i > entry)) {
      throw new InvalidArgument(`${at}: @Middleware(CacheControl, ...) is mounted after @ResponseCache, so a stored reply would go out without its Cache-Control: write it below @ResponseCache, or on the controller`);
    }
    if (options.scope === 'principal') return;
    const shaper = [...controller.Descriptor.Middlewares, ...route.Middlewares].find((m) => repliesPerPrincipal(m.Type));
    if (shaper !== undefined) {
      throw new InvalidArgument(`${at}: @ResponseCache scope '${options.scope}' would give one caller's reply to others, but ${shaper.Type.name} shapes the reply per principal: cache this route per principal or not at all`);
    }
    // without a tenant part the tenant key is the shared one
    if (options.scope === 'tenant' && !this.Container.hasRegistered(IdempotencyScopePart) && !this.Container.hasRegistered(CacheScope)) {
      throw new InvalidArgument(`${at}: @ResponseCache scope 'tenant' needs a tenant in the key: install @spinajs/tenancy-http, or register an IdempotencyScopePart or a CacheScope`);
    }
    const unkeyed = this.unkeyedArgument(route, controller, options.vary);
    if (unkeyed !== undefined) {
      throw new InvalidArgument(`${at}: @ResponseCache scope '${options.scope}' would give one caller's reply to others, but the route reads ${unkeyed[0]}: cache it with scope 'principal', ${unkeyed[1]}`);
    }
  }

  /** Why a stored reply must not answer the route of `own`, read from the middlewares mounted on it; undefined when it may. */
  public refusalToServe(own: RouteMiddleware, mounted: readonly RouteMiddleware[], scope: ResponseCacheScope): string | undefined {
    const entry = mounted.indexOf(own);
    if (entry < 0) return 'the middlewares mounted on the route cannot be read';
    // outer and beforePolicy middlewares run before this one wherever they are written
    const skipped = mounted.slice(entry + 1).find((m) => m.Stage !== 'outer' && m.Stage !== 'beforePolicy' && HOOKS.some((hook) => hook in m));
    if (skipped !== undefined) {
      return `${skipped.constructor.name} is mounted after @ResponseCache, so a stored reply would skip it: write its decorator below @ResponseCache`;
    }
    // a global route middleware is not among the descriptors checkRoute read
    const shaper = scope === 'principal' ? undefined : mounted.find((m) => repliesPerPrincipal(m.constructor));
    return shaper === undefined ? undefined : `${shaper.constructor.name} shapes the reply per principal, which scope '${scope}' would share`;
  }

  /** What a route argument reads of the request that the key of a wider scope does not hold, and what to do about it. */
  private unkeyedArgument(route: IRoute, controller: IController, vary: readonly string[]): readonly [string, string] | undefined {
    const keyed = new Set(['accept', 'x-data-transform', ...vary]);
    for (const param of route.Parameters.values()) {
      if (REQUEST_OBJECTS.has(param.Type)) return [`the ${param.Type === REQ ? 'request' : 'response'} object of the argument ${this.nameOf(param)}, whose reads the key cannot see`, DECLARE];
      const headers = this.headersOf(param);
      if (headers?.length === 0) return [`the header of the argument ${this.nameOf(param)}, which @Header() does not name`, "or write @Header('<name>') and name the header in vary"];
      if (headers === undefined && !KEYED_ARGUMENTS.has(param.Type)) return [`the argument ${this.nameOf(param)} of type '${param.Type}', which is not in the key`, 'or read the value from the URL'];
      const unkeyed = headers?.find((header) => !keyed.has(header));
      if (unkeyed !== undefined) return [`the header ${unkeyed}, which is not in the key`, 'or name the header in vary'];
    }
    // http calls the action with req, res and next after the declared arguments; a default or rest parameter does not count in length
    const action: unknown = Reflect.get(controller, route.Method);
    const declared = route.Parameters.size;
    if (typeof action === 'function' && action.length > declared) return [`the request http passes after the ${declared} declared argument${declared === 1 ? '' : 's'} (the action takes ${action.length}), whose reads the key cannot see`, DECLARE];
    return undefined;
  }

  /**
   * The request headers an argument reads, undefined for one that reads no header; [] for `@Header()` without a key, whose
   * header is its argument's name, which http fills in only after the routes are registered.
   */
  private headersOf({ Type, Options }: IRouteParameter): readonly string[] | undefined {
    if (Type !== FROM_HEADER) return HEADER_ARGUMENTS.get(Type);
    const key = asPlainObject(Options)?.key;
    return isNonEmptyString(key) ? [key.toLowerCase()] : [];
  }

  private nameOf({ Name, Index }: IRouteParameter): string {
    return Name === '' ? `#${Index + 1}` : Name;
  }
}
