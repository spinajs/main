import { AsyncLocalStorage } from 'node:async_hooks';
import { Config } from '@spinajs/configuration';
import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Logger, Perf } from '@spinajs/log-common';
import type { Log } from '@spinajs/log-common';
import { CACHE_METRICS, CacheService } from '@spinajs/cache';
import type { Cache } from '@spinajs/cache';
import { BaseController, DataTransformer, IdempotencyScopePart, Response, RouteMiddleware, routeChainName } from '@spinajs/http';
import type { CapturedJsonReply, IActionLocalStoregeContext, IController, IRoute, IRouteInvocation, IRouteMiddlewareDoc, IRouteOutcome } from '@spinajs/http';
import { withTimeout } from '@spinajs/util';
import { ResponseCacheKeyPart, principalIn, responseCacheKey } from './key.js';
import { resolveResponseCacheOptions } from './options.js';
import type { ResolvedResponseCacheOptions, ResponseCacheOptions, ResponseCacheStore } from './options.js';
import { ResponseReads } from './reads.js';
import type { ReadRefusal } from './reads.js';
import { CachedResponse } from './response.js';
import { cacheDirectives, repliesPerPrincipal } from './route-support.js';
import { ResponseCacheRules } from './rules.js';
import './schema.js';

export type HttpRequest = IRouteInvocation['req'];
export type HttpResponse = IRouteInvocation['res'];

const FAILURE_LOG_INTERVAL_MS = 60_000;

/** Why responseCacheKey gave a per-principal request no key; each reason asks for another fix. */
function withoutPrincipal(storage: IActionLocalStoregeContext): string {
  if (!('Principal' in storage) || storage.Principal == null) {
    return "a request without req.storage.Principal runs uncached: @spinajs/authz-http resolves it, req.storage.AuthnPrincipal of @spinajs/authn-http alone is not read; declare scope: 'shared' with its sharedBecause when the reply is the same for everyone";
  }
  if (principalIn(storage) === undefined) {
    return 'a request whose req.storage.Principal is not a principal the key can read (an id that is not a string, an authenticated that is not a boolean, a malformed ceiling or sign-in) runs uncached';
  }
  return "a request with an unauthenticated principal (the anonymous principal every caller without credentials gets) runs uncached; a page for visitors is cached with scope: 'shared'";
}

/**
 * What the two middlewares of `@ResponseCache` share: the checks of the route, the key of a request, the calls of the
 * cache, and what of a finished route may be kept. Inner stage, so the policy gate runs on every request.
 */
export abstract class CachedRouteMiddleware extends RouteMiddleware {
  @Autoinject(Container)
  protected Container!: IContainer;

  @Autoinject(AsyncLocalStorage)
  protected Storage!: AsyncLocalStorage<IActionLocalStoregeContext>;

  @Autoinject(Array.chainOf(IdempotencyScopePart))
  protected ScopeParts!: IdempotencyScopePart[];

  @Autoinject(Array.chainOf(ResponseCacheKeyPart))
  protected KeyParts!: ResponseCacheKeyPart[];

  @Autoinject(CacheService)
  protected Caches!: CacheService;

  @Logger('cache')
  protected Log!: Log;

  @Config('cache.http.timeout')
  protected Timeout!: number;

  @Autoinject(ResponseCacheRules)
  protected Rules!: ResponseCacheRules;

  /** The option `store` this class implements. */
  protected abstract readonly Store: ResponseCacheStore;

  /** `http:<ROUTE TYPE> <mounted path>` */
  protected namespace = '';

  protected replies!: Cache;

  // a request of another method (HEAD on a GET route) is answered from the store, never stored: the method is not in the key
  private routeMethod = '';

  // when a cache call of this route (lookup, store) last logged a failure
  private readonly failedAt = new Map<string, number>();

  // settled by the first request: the route's middleware instances exist only after every onRegister ran
  private servable?: boolean;

  protected options!: ResolvedResponseCacheOptions;

  constructor(private readonly given: ResponseCacheOptions) {
    super();
  }

  public async onRegister(route: IRoute, path: string, controller: IController): Promise<void> {
    const at = `${String(route.Type).toUpperCase()} ${path}`;
    // checked here too: @Middleware(ResponseCacheMiddleware, options) mounts it with options nobody checked
    this.options = resolveResponseCacheOptions(this.given, at);
    const { store = 'body' } = this.options;
    if (store !== this.Store) {
      throw new InvalidArgument(`${at}: ${this.constructor.name} keeps store '${this.Store}', not '${store}': @ResponseCache mounts the right middleware`);
    }
    this.Rules.checkRoute(this, route, at, controller, this.options);
    // checked here: cache() refuses an unknown name only at the first request
    this.Caches.settings(this.options.cache);
    this.routeMethod = String(route.Type).toUpperCase();
    this.namespace = routeChainName(route, path);
    this.replies = this.Caches.cache(this.options.cache);
  }

  public override documentation(): IRouteMiddlewareDoc {
    return {
      headers: { ETag: { description: 'The ETag of the reply: a hash of its bytes, unless the route sets its own', type: 'string' } },
      responses: { '304': { description: 'Not Modified: If-None-Match names the current reply, and none of its tags changed since' } },
    };
  }

  /** False, once and for good, when a stored reply of this route would skip a middleware that shapes it (R12). */
  protected servesFromStore({ route, controller }: IRouteInvocation): boolean {
    if (this.servable === undefined) {
      const mounted = controller instanceof BaseController ? controller.MountedMiddlewares(route.Method) : [];
      const refusal = this.Rules.refusalToServe(this, mounted, this.options.scope);
      this.servable = refusal === undefined;
      if (refusal !== undefined) {
        this.write((log) => log.error({ route: this.namespace, refusal }, 'Response cache of ${route} never answers from the store: ${refusal}'));
      }
    }
    return this.servable;
  }

  /** undefined: the request runs uncached. A key part that throws is a cache failure (R8), never a failed request. */
  protected keyOf(req: HttpRequest, storage: IActionLocalStoregeContext): string | undefined {
    try {
      // checked on the request, not on the route's arguments: any argument, and an action given req, may read the body
      if (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0) {
        return this.uncached('a request with a body runs uncached, because the body is not in the key');
      }
      // on every scope: a stored reply is replayed without its transformer, so it would keep the view of its first caller
      // (tenant, shared) or of its caller's decision at store time (principal)
      if (this.transformedPerPrincipal(req)) {
        return this.uncached('a request whose x-data-transform shapes the reply per principal runs uncached, because a stored reply is replayed without the transformer');
      }
      const key = responseCacheKey({ namespace: this.namespace, scope: this.options.scope, vary: this.options.vary }, req, storage, this.ScopeParts, this.KeyParts);
      return key ?? this.uncached(withoutPrincipal(storage));
    } catch (error) {
      this.write((log) => log.warn({ error, route: this.namespace }, 'Response cache of ${route}: the key could not be computed, the request runs uncached'));
      return undefined;
    }
  }

  /** Collects what the action reads: the action and the ORM collector find it in the request's store. */
  protected startReads(key: string, storage: IActionLocalStoregeContext): ResponseReads {
    const reads = this.Storage.run(storage, () => new ResponseReads(this.replies, key, this.options.tags, this.Timeout));
    storage.responseReads = reads;
    return reads;
  }

  /** The reply of a finished route when it may be kept, or its ETag; one that says no-store is named in the log. */
  protected replyToKeep(outcome: IRouteOutcome, res: HttpResponse): CapturedJsonReply | undefined {
    const reply = this.storableReply(outcome, res);
    if (reply === undefined && cacheDirectives(res).includes('no-store')) {
      this.uncached('nothing is kept of a reply that says Cache-Control: no-store; @spinajs/authn-http sets it on every request it signs in, so for a signed-in caller only a route that sets its own Cache-Control is cached');
    }
    return reply;
  }

  /** Counts why nothing was kept for what the action read. */
  protected refused(reason: ReadRefusal | undefined): void {
    if (reason === undefined) return;
    Perf.count(CACHE_METRICS.skip, 1, { cache: this.replies.name, layer: 'http', reason });
    if (reason === 'principal') {
      this.uncached('its action read rows filtered by who is asking (.accessible(), .withAccess(), .withFields(), .within()), so nothing is kept for it');
    }
  }

  /**
   * onAround runs outside the action's AsyncLocalStorage context, and a CacheScope provider (the tenant) reads that
   * context. Bounded by cache.http.timeout: a store that does not answer (a Redis client queueing while it reconnects)
   * must not hold the request.
   */
  protected async inStore<T>(storage: IActionLocalStoregeContext, what: string, op: () => Promise<T>): Promise<T | undefined> {
    try {
      return await withTimeout(this.Storage.run(storage, op), this.Timeout, () => new Error(`the cache did not answer within ${this.Timeout} ms`));
    } catch (error) {
      this.failed(what, 'failed and is read as a miss; further failures of it in the next minute are not logged', error);
      return undefined;
    }
  }

  /** What CachedResponse.toStore() keeps, for a request of the route's own method only (CH2-D16). */
  private storableReply(outcome: IRouteOutcome, res: HttpResponse): CapturedJsonReply | undefined {
    if (res.req.method !== this.routeMethod) return undefined;
    const { reply, error } = outcome;
    if (reply?.status !== 304) return CachedResponse.toStore(outcome, res, this.options.scope);
    // Express made the 304 of the action's 2xx reply and dropped its Content-Type; the action's own 304 keeps that status here
    const sent: unknown = res.locals.response;
    if (!(sent instanceof Response)) return undefined;
    const type = sent.headers.find(({ Name }) => Name.toLowerCase() === 'content-type')?.Value;
    const headers = { ...reply.headers, 'content-type': String(type ?? 'application/json; charset=utf-8') };
    return CachedResponse.toStore({ reply: { ...reply, status: sent.statusCode, headers }, error }, res, this.options.scope);
  }

  /** A store that is down fails every request: one warning per call and minute, not one per request. */
  protected failed(what: string, outcome: string, error?: unknown): void {
    const now = Date.now();
    const last = this.failedAt.get(what);
    if (last === undefined || now - last >= FAILURE_LOG_INTERVAL_MS) {
      this.failedAt.set(what, now);
      // what and outcome are this class's own texts, written into the template so the logger does not quote them
      this.write((log) => log.warn({ error, route: this.namespace, what }, `Response cache of \${route}: ${what} ${outcome}`));
    }
  }

  /** http resolves the transformer of `x-data-transform` at each reply, so it is looked up here the same way. */
  private transformedPerPrincipal(req: HttpRequest): boolean {
    const asked = req.headers['x-data-transform'];
    if (typeof asked !== 'string') return false;
    const transformer = this.Container.resolve(Array.ofType(DataTransformer)).find((t) => t.Type === asked);
    return transformer !== undefined && repliesPerPrincipal(transformer.constructor);
  }

  /** One warning per reason and route. */
  protected uncached(reason: string): undefined {
    this.write((log) => log.warnOnce(`response cache of ${this.namespace}: ${reason}`, { route: this.namespace, reason }, 'Response cache of ${route}: ${reason}'));
    return undefined;
  }

  /** `@Logger` throws at each read when the configuration names an unknown target. */
  private write(line: (log: Log) => void): void {
    try {
      line(this.Log);
    } catch {
      // A logger that cannot write must not fail the request.
    }
  }
}
