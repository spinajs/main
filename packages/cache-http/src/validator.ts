import { CacheKeys } from '@spinajs/cache';
import { Autoinject, Container, Injectable, NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { BaseController, NotModified, ServerMiddleware, etagMatches, proceedUnlessGone, sendReply } from '@spinajs/http';
import type { IActionLocalStoregeContext, IRouteInvocation, IRouteOutcome } from '@spinajs/http';
import { asPlainObject } from '@spinajs/util';
import { CachedRouteMiddleware } from './cached-route.js';
import type { HttpRequest, HttpResponse } from './cached-route.js';
import type { ResponseReads } from './reads.js';
import { isHeaderValue, repliesPerPrincipal } from './route-support.js';

interface StoredValidator {
  readonly etag: string;
  /** The `Cache-Control` the route set on the reply itself. */
  readonly cacheControl?: string;
}

// the test of Express's freshness check (the `fresh` package): such a request gets the full reply
const NO_CACHE = /(?:^|,)\s*no-cache\s*(?:,|$)/i;

// an entity-tag (RFC 9110 8.8.3); anything else could make setHeader throw on the 304
const ENTITY_TAG = /^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/;

/** The ETag and the Cache-Control; undefined without a valid ETag. The value may come from a store, written by another version or application. */
function validatorOf(etag: unknown, cacheControl: unknown): StoredValidator | undefined {
  if (typeof etag !== 'string' || !ENTITY_TAG.test(etag)) return undefined;
  return isHeaderValue('Cache-Control', cacheControl) ? { etag, cacheControl } : { etag };
}

function storedValidator(value: unknown): StoredValidator | undefined {
  const entry = asPlainObject(value);
  return validatorOf(entry?.etag, entry?.cacheControl);
}

/**
 * Keeps the ETag a reply already carries, under the route's tags and those its action reported, and answers a matching
 * If-None-Match with 304 before the action. Its entry is the ETag, never the reply, and it never makes an ETag of its
 * own. Mounted by `@ResponseCache({ store: 'validator' })`.
 */
@Injectable()
@NewInstance()
export class ResponseValidatorMiddleware extends CachedRouteMiddleware {
  @Autoinject(Container)
  protected Container!: IContainer;

  @Autoinject(CacheKeys)
  protected Keys!: CacheKeys;

  protected override readonly Store = 'validator';

  // settled by the first request, as in servesFromStore
  private shaped?: boolean;

  public override async onAround(invocation: IRouteInvocation, proceed: () => Promise<IRouteOutcome>): Promise<void> {
    const { req, res, storage } = invocation;
    const key = this.servesFromStore(invocation) ? await this.keyOf(req, storage) : undefined;
    if (key === undefined) {
      await proceedUnlessGone(proceed);
      return;
    }
    if (await this.answered(req, res, key, storage)) return;
    const reads = this.startReads(key, storage);
    // the action must not read before the versions of the named tags are known (H3)
    await reads.ready();
    const outcome = await proceedUnlessGone(proceed);
    if (outcome !== undefined) await this.keepValidator(reads, outcome, res, storage);
  }

  /**
   * False too where a middleware shapes the reply per caller: a 304 before the action skips its onAfter, and after a
   * permission change would leave the caller with a body the server would no longer send (H12).
   */
  protected override servesFromStore(invocation: IRouteInvocation): boolean {
    return super.servesFromStore(invocation) && !this.shapedPerCaller(invocation);
  }

  /** The stored reply's key under a prefix of its own: an ETag is never read as a reply of the same key (decision H8). */
  protected override async keyOf(req: HttpRequest, storage: IActionLocalStoregeContext): Promise<string | undefined> {
    const key = await super.keyOf(req, storage);
    return key === undefined ? undefined : this.Keys.hash(['http-validator', key]);
  }

  private shapedPerCaller({ route, controller }: IRouteInvocation): boolean {
    this.shaped ??=
      (this.Container.getRegisteredTypes(ServerMiddleware) ?? []).some(repliesPerPrincipal) ||
      (controller instanceof BaseController && controller.MountedMiddlewares(route.Method).some((m) => repliesPerPrincipal(m.constructor)));
    return this.shaped;
  }

  private async answered(req: HttpRequest, res: HttpResponse, key: string, storage: IActionLocalStoregeContext): Promise<boolean> {
    const asked = req.headers['if-none-match'];
    if (asked === undefined || NO_CACHE.test(req.headers['cache-control'] ?? '')) return false;
    // get answers a fresh entry only, and none whose tag versions the store no longer holds
    const kept = storedValidator(await this.inStore(storage, 'lookup', () => this.replies.get<unknown>(key, { layer: 'http' })));
    if (kept === undefined || !etagMatches(asked, kept.etag)) return false;
    const headers = [{ Name: 'ETag', Value: kept.etag }];
    // the 304 says what the 200 says: the route's own header wins over one set before the route (authn-http's no-store)
    if (kept.cacheControl !== undefined) headers.push({ Name: 'Cache-Control', Value: kept.cacheControl });
    await sendReply(req, res, new NotModified({ Headers: headers }));
    return true;
  }

  private async keepValidator(reads: ResponseReads, outcome: IRouteOutcome, res: HttpResponse, storage: IActionLocalStoregeContext): Promise<void> {
    // none with http.etag: false and no ETag of the route's own: nothing a later If-None-Match could be compared with
    const headers = this.replyToKeep(outcome, res)?.headers;
    const validator = validatorOf(headers?.etag, headers?.['cache-control']);
    if (validator === undefined) return;
    this.refused(await this.inStore(storage, 'store', () => reads.keep<StoredValidator>(reads.key, { ttl: this.options.ttl }, validator, (held) => storedValidator(held)?.etag !== validator.etag)));
  }
}
