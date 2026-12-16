import { CACHE_METRICS, hashKey } from '@spinajs/cache';
import { Injectable, NewInstance } from '@spinajs/di';
import { BaseController, NotModified, RouteClientGone, ServerMiddleware, etagMatches, sendReply } from '@spinajs/http';
import type { CapturedJsonReply, IActionLocalStoregeContext, IRouteInvocation, IRouteMiddlewareDoc, IRouteOutcome, RouteMiddleware } from '@spinajs/http';
import { Perf } from '@spinajs/log-common';
import { ResponseCacheMiddleware } from './middleware.js';
import { ResponseReads } from './reads.js';
import type { ReadRefusal } from './reads.js';

// middleware.ts keeps its aliases module-local; these are the same types
type HttpRequest = IRouteInvocation['req'];
type HttpResponse = IRouteInvocation['res'];

interface StoredValidator {
  readonly etag: string;
}

// the test of Express's freshness check (the `fresh` package): such a request gets the full reply
const NO_CACHE = /(?:^|,)\s*no-cache\s*(?:,|$)/i;

// an entity-tag (RFC 9110 8.8.3); anything else could make setHeader throw on the 304
const ENTITY_TAG = /^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/;

/** middleware.ts keeps this convention module-local. */
const repliesPerPrincipal = (type: object): boolean => 'PerPrincipalReply' in type && type.PerPrincipalReply === true;

/** The ETag of a kept entry or of reply headers; undefined for a value another version or application wrote. */
function etagIn(value: unknown): string | undefined {
  return typeof value === 'object' && value !== null && 'etag' in value && typeof value.etag === 'string' && ENTITY_TAG.test(value.etag) ? value.etag : undefined;
}

/**
 * Keeps the ETag a `@ResponseCache` reply already carries, under the route's tags and those its action reported, and
 * answers a matching If-None-Match with 304 before the action. It registers, keys and calls the cache as
 * ResponseCacheMiddleware does; its entry is the ETag, never the reply, and it never makes an ETag of its own.
 */
@Injectable()
@NewInstance()
export class ResponseValidatorMiddleware extends ResponseCacheMiddleware {
  // one warning per reason and route
  private readonly said = new Set<string>();

  // settled by the first request, as servesFromStore: the route's middleware instances exist only then
  private shaped?: boolean;

  public override documentation(): IRouteMiddlewareDoc {
    return {
      headers: { ETag: { description: 'The ETag of the reply: a hash of its bytes, unless the route sets its own', type: 'string' } },
      responses: { '304': { description: 'Not Modified: If-None-Match names the current reply, and none of its tags changed since' } },
    };
  }

  public override async onAround(invocation: IRouteInvocation, proceed: () => Promise<IRouteOutcome>): Promise<void> {
    const { req, res, storage } = invocation;
    const key = this.servesFromStore(invocation) ? this.keyOf(req, storage) : undefined;
    if (key === undefined) {
      await this.run(proceed);
      return;
    }
    // before If-None-Match is read: a 304 here would skip the onAfter of a filter entered before this middleware
    const shaped = this.shapedPerCaller(invocation);
    if (!shaped && (await this.answered(req, res, key, storage))) return;
    // inside the request's store, as every cache call of this package
    const reads = this.Storage.run(storage, () => new ResponseReads(this.replies, key, this.options.tags, this.Timeout));
    // set on a shaped route too: the body cache behind this middleware stores under the tags reported here
    storage.responseReads = reads;
    // on a body route the body cache waits for it, on a miss only
    if (this.options.store === 'validator') await reads.ready();
    const outcome = await this.run(proceed);
    if (outcome === undefined) return;
    if (shaped) this.refused(reads.refusal());
    else await this.keepValidator(reads, outcome, res, storage);
  }

  /** The stored reply's key under a prefix of its own: both entries live in the same cache (decision H8). */
  protected override keyOf(req: HttpRequest, storage: IActionLocalStoregeContext): string | undefined {
    const key = super.keyOf(req, storage);
    return key === undefined ? undefined : hashKey(['http-validator', key]);
  }

  /** Express answers 304 itself when the request already names the reply's ETag; the reply behind it is the 200 (CH3-D8). */
  protected override storableReply(outcome: IRouteOutcome, res: HttpResponse): CapturedJsonReply | undefined {
    const reply = outcome.reply;
    if (reply === null || reply.status !== 304) return super.storableReply(outcome, res);
    // Express drops Content-Type from the 304 it answers (res.send); the reply behind it is the JSON 200 the capture rebuilt
    return super.storableReply({ reply: { ...reply, status: 200, headers: { 'content-type': 'application/json; charset=utf-8', ...reply.headers } }, error: outcome.error }, res);
  }

  /**
   * A middleware that rewrites the reply on its way out runs again on a stored body, never on a 304 before the action:
   * after a permission change such a 304 would leave the caller with a body the server would no longer send (H12).
   */
  private shapedPerCaller({ route, controller }: IRouteInvocation): boolean {
    if (this.shaped === undefined) {
      const mounted: readonly RouteMiddleware[] = controller instanceof BaseController ? controller.MountedMiddlewares(route.Method) : [];
      // on a body route CH2's replay runs every onAfter again and Express answers the 304 from it, so no hook is trusted (CH3-D11)
      const body = this.options.store !== 'validator';
      this.shaped =
        !mounted.includes(this) ||
        (this.Container.getRegisteredTypes(ServerMiddleware) ?? []).some(repliesPerPrincipal) ||
        mounted.some((m) => repliesPerPrincipal(m.constructor) || (body && !(m instanceof ResponseCacheMiddleware) && 'onAfter' in m));
    }
    return this.shaped;
  }

  private async answered(req: HttpRequest, res: HttpResponse, key: string, storage: IActionLocalStoregeContext): Promise<boolean> {
    const asked = req.headers['if-none-match'];
    if (asked === undefined || NO_CACHE.test(req.headers['cache-control'] ?? '')) return false;
    // get answers a fresh entry only, and none whose tag versions the store no longer holds
    const etag = etagIn(await this.inStore(storage, 'lookup', () => this.replies.get<unknown>(key, { layer: 'http' })));
    if (etag === undefined || !etagMatches(asked, etag)) return false;
    await sendReply(req, res, new NotModified({ Headers: [{ Name: 'ETag', Value: etag }] }));
    return true;
  }

  /** A route the client left leaves no reply to keep. */
  private async run(proceed: () => Promise<IRouteOutcome>): Promise<IRouteOutcome | undefined> {
    try {
      return await proceed();
    } catch (error) {
      if (error instanceof RouteClientGone) return undefined;
      throw error;
    }
  }

  private async keepValidator(reads: ResponseReads, outcome: IRouteOutcome, res: HttpResponse, storage: IActionLocalStoregeContext): Promise<void> {
    const reply = this.storableReply(outcome, res);
    if (reply === undefined) {
      // on a body route the body cache says the same
      if (this.options.store === 'validator' && /\bno-store\b/i.test(String(res.getHeader('cache-control') ?? ''))) {
        this.warnOnce('a reply that says Cache-Control: no-store keeps no ETag; @spinajs/authn-http sets it on every request it signs in, so for a signed-in caller only a route that sets its own Cache-Control keeps one');
      }
      return;
    }
    // none with http.etag: false and no ETag of the route's own: nothing a later If-None-Match could be compared with
    const etag = etagIn(reply.headers);
    if (etag === undefined) return;
    this.refused(await this.inStore(storage, 'store', () => reads.keep<StoredValidator>(reads.key, { ttl: this.options.ttl }, { etag }, (held) => etagIn(held) !== etag)));
  }

  private refused(reason: ReadRefusal | undefined): void {
    if (reason !== undefined && reason !== 'replayed') Perf.count(CACHE_METRICS.skip, 1, { cache: this.replies.name, layer: 'http', reason });
    if (reason === 'principal') {
      this.warnOnce('its action read rows filtered by who is asking (.accessible(), .withAccess(), .withFields(), .within()), so nothing is kept for it');
    }
  }

  private warnOnce(reason: string): void {
    if (this.said.has(reason)) return;
    this.said.add(reason);
    this.Log.warn({ route: this.namespace, reason }, 'Response cache of ${route}: ${reason}');
  }
}
