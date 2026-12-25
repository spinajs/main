import { Autoinject, Container, DI, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { ChangeBus, changeTagsField, engineLog, isValidField, thrownError } from '@spinajs/authz';
import type { AuthzChange } from '@spinajs/authz';
import { CACHE_METRICS, CacheService, stampBumps } from '@spinajs/cache';
import type { TagBus, TagBump } from '@spinajs/cache';
import { Perf } from '@spinajs/log-common';
import { EVERY_DOMAIN, changeBusTags, readAuthzChangeTag } from './tags.js';

/** The part of the cache the bus uses: its tag bus, and the apply of bumps to this process's stores. CacheService is one. */
export interface TagTransport {
  readonly bus: TagBus;
  apply(bumps: readonly TagBump[]): Promise<void>;
}

/** Stamps of published bumps whose echo has not come back; past this count the oldest is forgotten. */
export const MAX_REMEMBERED_STAMPS = 10_000;

/**
 * A ChangeBus on the cache tag bus (CacheService.bus): every process that tag bus reaches hears every change.
 * Select it with `authz.bus.service: 'TagBusChangeBus'`. Subscribers on this process hear a change at once;
 * the copy that comes back from the tag bus is recognised by its stamps and skipped.
 */
@Singleton()
@Injectable(ChangeBus)
export class TagBusChangeBus extends ChangeBus {
  /** The container that resolved the bus; undefined when it was built with new. */
  @Autoinject(Container)
  protected Container: IContainer | undefined;

  protected retryMs = 5000;

  private readonly subscribers = new Set<(c: AuthzChange) => void>();
  private readonly sent = new Set<string>();
  private readonly log = engineLog('authz-cache-bus');
  private connection?: Promise<TagTransport>;
  private unsubscribe?: () => void;
  private stopGaps?: () => void;
  private missed = false;
  private watching = false;
  private disposed = false;
  private timer?: NodeJS.Timeout;

  async publish(change: AuthzChange): Promise<void> {
    this.deliver(change);
    // A disposed bus must not connect again: nothing would end that subscription. A local change re-syncs this process
    // only: the other processes did not miss what this one did.
    if (this.disposed || change.local === true) return;
    const bumps = stampBumps(changeBusTags(change));
    for (const bump of bumps) this.remember(bump.version);
    try {
      const transport = await this.connect();
      // Applied here first, so this process's stores are invalid even when the tag bus refuses the bumps.
      // A failed apply must not keep the change from the other processes.
      await transport.apply(bumps).catch((err: unknown) => {
        Perf.count(CACHE_METRICS.error, 1, { op: 'bump' });
        this.log.error({ error: thrownError(err) }, 'authz change bus: applying a change to the cache stores of this process failed');
      });
      await transport.bus.publish(bumps);
    } catch (err) {
      Perf.count(CACHE_METRICS.error, 1, { op: 'publish' });
      this.log.error({ error: thrownError(err) }, 'authz change bus: publishing a change on the tag bus failed and is not sent again; other processes keep their decisions until they expire or reload');
    }
  }

  subscribe(fn: (c: AuthzChange) => void): () => void {
    const entry = (c: AuthzChange) => fn(c);
    this.subscribers.add(entry);
    // Until the tag bus listens, changes published elsewhere pass this process by.
    if (this.unsubscribe === undefined) this.missed = true;
    this.listen();
    return () => {
      this.subscribers.delete(entry);
    };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.subscribers.clear();
    const connected = this.connection;
    this.connection = undefined;
    if (connected) await connected.catch(() => undefined);
    const unsubscribe = this.unsubscribe;
    const stopGaps = this.stopGaps;
    this.unsubscribe = undefined;
    this.stopGaps = undefined;
    // On di.dispose the tag bus may already be disposed: each step is left on its own.
    for (const leave of [stopGaps, unsubscribe]) {
      try {
        leave?.();
      } catch (err) {
        this.log.error({ error: thrownError(err) }, 'authz change bus: leaving the tag bus failed');
      }
    }
  }

  /** Resolved per attempt, not injected: a cache that cannot start yet must not fail the bus, which retries. */
  protected async transport(): Promise<TagTransport> {
    // The container that built the bus: an application in a child container has its own CacheService and tag bus.
    return (this.Container ?? DI.RootContainer).resolve(CacheService);
  }

  /** The transport, subscribed to once; a failed attempt is made again by the next call. */
  protected connect(): Promise<TagTransport> {
    this.watchDispose();
    if (this.connection === undefined) {
      const connecting = this.transport().then((transport) => {
        this.unsubscribe ??= transport.bus.subscribe((bumps) => this.receive(bumps));
        // Same synchronous step as subscribe: a pub/sub bus may report a gap right after it.
        this.stopGaps ??= transport.bus.onGap(() => this.deliverEverything());
        this.resync();
        return transport;
      });
      this.connection = connecting;
      connecting.catch(() => {
        if (this.connection === connecting) this.connection = undefined;
      });
    }
    return this.connection;
  }

  /** AuthzService subscribes once, at boot: a cache that cannot start yet must not leave the process deaf. */
  private listen(): void {
    // A disposed bus must not connect again: nothing would end that subscription.
    if (this.disposed) return;
    void this.listening();
  }

  private async listening(): Promise<void> {
    try {
      await this.connect();
    } catch (err) {
      this.log.error({ error: thrownError(err) }, 'authz change bus: cannot listen on the tag bus, retrying');
      if (this.disposed || this.timer) return;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        if (!this.disposed) this.listen();
      }, this.retryMs);
      this.timer.unref?.();
    }
  }

  /**
   * Changes published while this process could not listen are unknown: its own subscribers drop everything. Called by
   * every connection that succeeds, also one a publish made, so the re-sync never waits for the listen retry.
   */
  private resync(): void {
    if (!this.missed) return;
    this.missed = false;
    this.deliverEverything();
  }

  private deliverEverything(): void {
    const resync: AuthzChange = { tags: Object.freeze(['*']), at: new Date(), local: true };
    this.deliver(Object.freeze(resync));
  }

  /** Container.dispose() disposes Services only; this bus is a plain singleton and would keep its tag bus subscription. */
  private watchDispose(): void {
    if (this.watching || this.Container === undefined) return;
    this.watching = true;
    this.Container.once('di.dispose', () => void this.dispose());
  }

  private receive(bumps: readonly TagBump[]): void {
    const byDomain = new Map<string, string[]>();
    for (const bump of bumps) {
      if (this.sent.delete(bump.version)) continue;
      const read = readAuthzChangeTag(bump.tag);
      if (read === undefined) continue;
      const domain = read.domain ?? EVERY_DOMAIN;
      const tags = byDomain.get(domain) ?? [];
      tags.push(read.tag);
      byDomain.set(domain, tags);
    }
    for (const [domain, tags] of byDomain) {
      const valid: readonly string[] = isValidField(changeTagsField, tags) ? tags : ['*'];
      this.deliver(Object.freeze({ ...(domain === EVERY_DOMAIN ? {} : { domain }), tags: Object.freeze([...valid]), at: new Date() }));
    }
  }

  private deliver(change: AuthzChange): void {
    for (const fn of [...this.subscribers]) {
      try {
        const result: unknown = fn(change);
        if (result instanceof Promise) result.catch((err: unknown) => this.fail(err));
      } catch (err) {
        this.fail(err);
      }
    }
  }

  private fail(err: unknown): void {
    this.log.error({ error: thrownError(err) }, 'authz change subscriber failed');
  }

  private remember(stamp: string): void {
    this.sent.add(stamp);
    if (this.sent.size <= MAX_REMEMBERED_STAMPS) return;
    const oldest = this.sent.values().next();
    if (oldest.done !== true) this.sent.delete(oldest.value);
  }
}
