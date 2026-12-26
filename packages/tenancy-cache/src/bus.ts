import { Autoinject, Container, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { CACHE_METRICS, CacheService, stampBumps } from '@spinajs/cache';
import type { TagBus, TagBump } from '@spinajs/cache';
import { Perf } from '@spinajs/log-common';
import { InProcessTenantChangeBus, TenantChangeBus, isTenantId } from '@spinajs/tenancy';
import type { TenantChange } from '@spinajs/tenancy';

const TAG_PREFIX = 'tenancy:registry:';

// Never a tenant id: ids are a-z, 0-9, '_' and '-'.
const EVERY_TENANT = '*';

/** The part of the cache the bus uses: its tag bus, and the apply of bumps to this process's stores. CacheService is one. */
export interface TagTransport {
  readonly bus: TagBus;
  apply(bumps: readonly TagBump[]): Promise<void>;
}

/** Stamps of published bumps whose echo has not come back; past this count the oldest is forgotten. */
export const MAX_REMEMBERED_STAMPS = 10_000;

/** The cache tag a change of `tenant` bumps, or of every tenant without one: an entry that carries it is dropped by that change. */
export function tenantChangeTag(tenant?: string): string {
  return TAG_PREFIX + (tenant ?? EVERY_TENANT);
}

function changeOf(tag: string): TenantChange | undefined {
  if (!tag.startsWith(TAG_PREFIX)) return undefined;
  const rest = tag.slice(TAG_PREFIX.length);
  if (rest === EVERY_TENANT) return {};
  return isTenantId(rest) ? { tenant: rest } : undefined;
}

/**
 * Carries tenant changes over the tag bus of `@spinajs/cache`, so the registry cache of every process sharing that bus
 * forgets a changed tenant. Listeners of this process hear a change at once; the copy that comes back from the tag bus
 * is recognised by its stamp and skipped. While the cache cannot be reached it reaches this process only, and retries;
 * once it connects after a failed attempt, and whenever the tag bus may have lost deliveries, it tells this process's
 * listeners that every tenant changed.
 */
@Singleton()
@Injectable(TenantChangeBus)
export class TagBusTenantChangeBus extends InProcessTenantChangeBus {
  @Autoinject(Container)
  protected Container!: IContainer;

  /** The delay between attempts to reach the cache, and the longest wait on it of one attempt or one publish. */
  protected retryMs = 5000;

  private readonly sent = new Set<string>();
  private connection?: Promise<TagTransport>;
  private unsubscribe?: () => void;
  private stopGaps?: () => void;
  private disposed = false;
  private deaf = false;
  private timer?: NodeJS.Timeout;

  /** Waits for the first attempt only: a cache that is ready listens before the first tenant request, a late one is retried. */
  public override async resolve(): Promise<void> {
    await this.listen();
    await super.resolve();
  }

  public override async dispose(): Promise<void> {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const connected = this.connection;
    this.connection = undefined;
    // Bounded: a cache that never answers must not hold the container's dispose; a late answer no longer subscribes.
    if (connected) await this.bounded(connected).catch(() => undefined);
    try {
      this.stopGaps?.();
      this.unsubscribe?.();
    } catch (error) {
      // On DI.dispose the tag bus may be disposed first.
      this.warn(error, 'tenancy-cache: leaving the cache tag bus failed');
    }
    this.stopGaps = undefined;
    this.unsubscribe = undefined;
    await super.dispose();
  }

  public override async publish(change: TenantChange): Promise<void> {
    // Here first, so a cache bus that is down still leaves this process correct.
    await super.publish(change);
    // A disposed bus must not resolve the cache again and subscribe for good.
    if (this.disposed) return;
    const bumps = stampBumps([tenantChangeTag(change.tenant)]);
    for (const bump of bumps) this.remember(bump.version);
    try {
      await this.bounded(this.send(bumps));
    } catch (error) {
      Perf.count(CACHE_METRICS.error, 1, { op: 'publish' });
      this.logError(error, 'tenancy-cache: a tenant change could not be published; the other processes see it after tenancy.registryCacheMs');
    }
  }

  /** Resolved per attempt, not injected: a cache that cannot start yet must not fail the bus, which retries. */
  protected async transport(): Promise<TagTransport> {
    // Awaited: the container hands back an instance it already holds without a promise.
    const service: CacheService = await this.Container.resolve(CacheService);
    return service;
  }

  /** The transport, subscribed to once; a failed attempt is made again by the next call. */
  protected connect(): Promise<TagTransport> {
    if (this.connection === undefined) {
      const connecting = this.transport().then((transport) => {
        if (this.disposed) return transport;
        this.unsubscribe ??= transport.bus.subscribe((bumps) => this.receive(bumps));
        // In the same step as subscribe: a pub/sub bus may report a gap right after it.
        this.stopGaps ??= transport.bus.onGap(() => this.deliver({}));
        return transport;
      });
      this.connection = connecting;
      connecting.catch(() => {
        if (this.connection === connecting) this.connection = undefined;
      });
    }
    return this.connection;
  }

  private async send(bumps: readonly TagBump[]): Promise<void> {
    const transport = await this.connect();
    // Applied here first, so this process's entries tagged with the tenant drop even when the tag bus refuses the bump.
    await transport.apply(bumps);
    await transport.bus.publish(bumps);
  }

  /** The cache must not hold tenancy: past retryMs an attempt counts as failed, and the work goes on unwatched. */
  private bounded<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`the cache did not answer within ${this.retryMs} ms`)), this.retryMs);
    });
    work.catch(() => undefined);
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }

  private listen(): Promise<void> {
    return this.bounded(this.connect()).then(
      () => {
        // What other processes changed while this one could not listen was missed: forget every tenant once.
        if (this.deaf && !this.disposed) this.deliver({});
        this.deaf = false;
        return undefined;
      },
      (error: unknown) => {
        this.deaf = true;
        this.warn(error, 'tenancy-cache: cannot listen on the cache tag bus, retrying; meanwhile tenant changes of other processes reach this one after tenancy.registryCacheMs');
        if (this.disposed || this.timer) return;
        this.timer = setTimeout(() => {
          this.timer = undefined;
          if (!this.disposed) void this.listen();
        }, this.retryMs);
        this.timer.unref?.();
      },
    );
  }

  /** A change that did not reach the other processes is an error, not a warning: they serve the old tenant meanwhile. */
  private logError(error: unknown, message: string): void {
    try {
      this.Log.error({ error }, message);
    } catch {
      // Built with new, or no logger is registered.
    }
  }

  private receive(bumps: readonly TagBump[]): void {
    const seen = new Set<string>();
    for (const bump of bumps) {
      if (this.sent.delete(bump.version) || seen.has(bump.tag)) continue;
      seen.add(bump.tag);
      const change = changeOf(bump.tag);
      if (change !== undefined) this.deliver(change);
    }
  }

  private remember(stamp: string): void {
    this.sent.add(stamp);
    if (this.sent.size <= MAX_REMEMBERED_STAMPS) return;
    const oldest = this.sent.values().next();
    if (oldest.done !== true) this.sent.delete(oldest.value);
  }
}
