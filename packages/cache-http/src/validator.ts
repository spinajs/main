import { CacheKeys } from '@spinajs/cache';
import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { BaseController, NotModified, ServerMiddleware, etagMatches, sendReply } from '@spinajs/http';
import type { IActionLocalStoregeContext, IRouteInvocation, IRouteOutcome } from '@spinajs/http';
import { asPlainObject } from '@spinajs/util';
import { CachedRouteMiddleware } from './cached-route.js';
import type { HttpRequest, HttpResponse } from './cached-route.js';
import type { ResponseReads } from './reads.js';
import { repliesPerPrincipal, runRoute } from './route-support.js';

interface StoredValidator {
  readonly etag: string;
}

// the test of Express's freshness check (the `fresh` package): such a request gets the full reply
const NO_CACHE = /(?:^|,)\s*no-cache\s*(?:,|$)/i;

// an entity-tag (RFC 9110 8.8.3); anything else could make setHeader throw on the 304
const ENTITY_TAG = /^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/;

/** The ETag of a kept entry or of reply headers; undefined for a value another version or application wrote. */
function etagIn(value: unknown): string | undefined {
  const etag = asPlainObject(value)?.etag;
  return typeof etag === 'string' && ENTITY_TAG.test(etag) ? etag : undefined;
}

/**
 * Keeps the ETag a reply already carries, under the route's tags and those its action reported, and answers a matching
 * If-None-Match with 304 before the action. Its entry is the ETag, never the reply, and it never makes an ETag of its
 * own. Mounted by `@ResponseCache({ store: 'validator' })`.
 */
@Injectable()
@NewInstance()
export class ResponseValidatorMiddleware extends CachedRouteMiddleware {
  @Autoinject(CacheKeys)
  protected Keys!: CacheKeys;

  protected override readonly Store = 'validator';

  // settled by the first request, as in servesFromStore
  private shaped?: boolean;

  public override async onAround(invocation: IRouteInvocation, proceed: () => Promise<IRouteOutcome>): Promise<void> {
    const { req, res, storage } = invocation;
    const key = this.servesFromStore(invocation) ? this.keyOf(req, storage) : undefined;
    if (key === undefined) {
      await runRoute(proceed);
      return;
    }
    if (await this.answered(req, res, key, storage)) return;
    const reads = this.startReads(key, storage);
    // the action must not read before the versions of the named tags are known (H3)
    await reads.ready();
    const outcome = await runRoute(proceed);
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
  protected override keyOf(req: HttpRequest, storage: IActionLocalStoregeContext): string | undefined {
    const key = super.keyOf(req, storage);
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
    const etag = etagIn(await this.inStore(storage, 'lookup', () => this.replies.get<unknown>(key, { layer: 'http' })));
    if (etag === undefined || !etagMatches(asked, etag)) return false;
    await sendReply(req, res, new NotModified({ Headers: [{ Name: 'ETag', Value: etag }] }));
    return true;
  }

  private async keepValidator(reads: ResponseReads, outcome: IRouteOutcome, res: HttpResponse, storage: IActionLocalStoregeContext): Promise<void> {
    // none with http.etag: false and no ETag of the route's own: nothing a later If-None-Match could be compared with
    const etag = etagIn(this.replyToKeep(outcome, res)?.headers);
    if (etag === undefined) return;
    this.refused(await this.inStore(storage, 'store', () => reads.keep<StoredValidator>(reads.key, { ttl: this.options.ttl }, { etag }, (held) => etagIn(held) !== etag)));
  }
}
