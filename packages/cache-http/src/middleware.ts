import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import type { CacheLookup, CacheOptions } from '@spinajs/cache';
import { sendReply } from '@spinajs/http';
import type { CapturedJsonReply, IActionLocalStoregeContext, IRouteInvocation, IRouteOutcome } from '@spinajs/http';
import { CachedRouteMiddleware } from './cached-route.js';
import type { HttpResponse } from './cached-route.js';
import { CachedResponse, replayableReply } from './response.js';
import { runRoute } from './route-support.js';
import { ResponseCacheWaits } from './waits.js';

/**
 * Stores the JSON reply of a GET route and answers a later request with the same key from the store, without the action
 * and the route middlewares mounted after this one. Mounted by `@ResponseCache`.
 */
@Injectable()
@NewInstance()
export class ResponseCacheMiddleware extends CachedRouteMiddleware {
  protected override readonly Store = 'body';

  // apart from Timeout: a store answers in milliseconds, a route in seconds
  @Config('cache.http.waitTimeout')
  protected WaitTimeout!: number;

  @Autoinject(ResponseCacheWaits)
  protected Waits!: ResponseCacheWaits;

  // keys of this route that one request of this process is refreshing; never a reply, which comes from each request's lookup
  private readonly refreshing = new Set<string>();

  private readonly inFlight = new Map<string, Promise<void>>();

  public async onAround(invocation: IRouteInvocation, proceed: () => Promise<IRouteOutcome>): Promise<void> {
    const { req, res, storage } = invocation;
    const key = this.servesFromStore(invocation) ? this.keyOf(req, storage) : undefined;
    if (key === undefined) {
      await runRoute(proceed);
      return;
    }
    let found = await this.lookup(key, storage);
    // a lookup the store did not answer is read as a miss: waiting and looking again would cost a second timeout
    const running = found?.hit === false ? this.inFlight.get(key) : undefined;
    // no await from here to runOnce() when nothing runs: lookups a store answers together would each run the route
    if (running !== undefined) found = await this.lookAgain(key, running, storage);
    // a corrupt entry, or one another version or application wrote, is a miss, never a 500
    const stored = found?.hit === true ? replayableReply(found.value) : undefined;
    // a stale hit is served while another request of this process refreshes the key: the store still holds it valid here
    const refreshes = found?.hit === true && found.stale && !this.refreshing.has(key);
    if (stored !== undefined && !refreshes) {
      await sendReply(req, res, new CachedResponse(stored));
      return;
    }
    // a hit whose value cannot be sent runs as a miss (a fresh one has no fill)
    await (refreshes ? this.refresh(key, found, res, storage, proceed) : this.runOnce(key, found, res, storage, proceed));
  }

  /** Waits for another request's run of the key, at most cache.http.waitTimeout, then looks the key up in its own scope. */
  private async lookAgain(key: string, running: Promise<void>, storage: IActionLocalStoregeContext): Promise<CacheLookup<CapturedJsonReply> | undefined> {
    // ended by the container's dispose too: the waiter then looks again and runs the route like one that gave up
    if ((await this.Waits.until(running, this.WaitTimeout)) === 'late') {
      this.failed('the run of the key by another request', `took longer than ${this.WaitTimeout} ms (cache.http.waitTimeout), so the request runs the route itself; further ones in the next minute are not logged`);
    }
    return this.lookup(key, storage);
  }

  private cacheOptions(): CacheOptions {
    return { ttl: this.options.ttl, swr: this.options.swr, tags: this.options.tags, layer: 'http' };
  }

  private lookup(key: string, storage: IActionLocalStoregeContext): Promise<CacheLookup<CapturedJsonReply> | undefined> {
    return this.inStore(storage, 'lookup', () => this.replies.lookup<CapturedJsonReply>(key, this.cacheOptions()));
  }

  private async runAndStore(key: string, found: CacheLookup<CapturedJsonReply> | undefined, res: HttpResponse, storage: IActionLocalStoregeContext, proceed: () => Promise<IRouteOutcome>): Promise<void> {
    if (found === undefined) {
      // the store did not answer the lookup: asking it for tag versions would cost a second timeout
      await runRoute(proceed);
      return;
    }
    const reads = this.startReads(key, storage);
    // the action must not read before the versions of the named tags are known (H3)
    await reads.ready();
    const outcome = await runRoute(proceed);
    const reply = outcome === undefined ? undefined : this.replyToKeep(outcome, res);
    if (reply === undefined) return;
    if (reads.seen) {
      // the tags the action read are known only now: keep() looks the key up again under all of them and fills only
      // when none moved since its first reading (H4)
      this.refused(await this.inStore(storage, 'store', () => reads.keep(key, { ttl: this.options.ttl, swr: this.options.swr }, reply)));
      return;
    }
    // a miss; a fresh hit runs only when its value could not be sent, and has no fill
    await this.inStore(storage, 'store', async () => found.fill?.(reply));
  }

  /** The first stale hit of a key in this process runs the route again and fills through the hit (plan A, K20). */
  private async refresh(key: string, found: CacheLookup<CapturedJsonReply> | undefined, res: HttpResponse, storage: IActionLocalStoregeContext, proceed: () => Promise<IRouteOutcome>): Promise<void> {
    this.refreshing.add(key);
    try {
      await this.runAndStore(key, found, res, storage, proceed);
    } finally {
      this.refreshing.delete(key);
    }
  }

  /** A miss runs the route; a miss of the same key meanwhile waits for it in onAround(). */
  private async runOnce(key: string, found: CacheLookup<CapturedJsonReply> | undefined, res: HttpResponse, storage: IActionLocalStoregeContext, proceed: () => Promise<IRouteOutcome>): Promise<void> {
    const flight = this.runAndStore(key, found, res, storage, proceed);
    const settled = flight.then(
      () => undefined,
      () => undefined,
    );
    this.inFlight.set(key, settled);
    try {
      await flight;
    } finally {
      // a waiter that gave up runs its own flight, which the first one must not drop
      if (this.inFlight.get(key) === settled) this.inFlight.delete(key);
    }
  }
}
