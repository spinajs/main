import { AsyncService, Autoinject, Container, DI, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config, resolveNamedService } from '@spinajs/configuration';
import { InvalidOption } from '@spinajs/exceptions';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { parseDuration } from '@spinajs/util';
import { stampBumps } from './bumps.js';
import { TagBus, preferredTagBus } from './bus.js';
import { Cache, CacheStore, DEFAULT_CACHE } from './contracts.js';
import type { CacheConsistency, CacheLookup, CacheOptions, CacheReadOptions, CacheSettings, TagBump } from './contracts.js';
import { CacheConfigError } from './errors.js';
import { CACHE_METRICS } from './metrics.js';
import { NamedCache } from './named-cache.js';
import type { CacheHost, OpenedStore } from './named-cache.js';

/** One entry of cache.caches as the schema fills it; the other keys belong to its store. */
interface CacheEntryConfig {
  readonly store: string;
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly consistency: CacheConsistency;
  readonly [key: string]: unknown;
}

/** The caches of one container and their bus. cache() resolves it on first use. */
@Singleton()
@Injectable()
export class CacheService extends AsyncService implements CacheHost {
  @Autoinject(Container)
  public Container: IContainer;

  @Config('cache.maxTtl')
  protected MaxTtl: string | number;

  @Config('cache.ttlJitter')
  public readonly TtlJitter: number;

  @Config('cache.breaker.failures')
  protected BreakerFailures: number;

  @Config('cache.breaker.resetAfter')
  protected BreakerResetAfter: string | number;

  @Config('cache.caches')
  protected Configured: Readonly<Record<string, CacheEntryConfig>>;

  @Logger('cache')
  protected Log: Log;

  /** cache.maxTtl when this service resolved. A later value does not count: open stores forget versions after this one. */
  public maxTtlMs: number;

  public bus: TagBus;

  // Read once: an invalidation outside a configuration branch must also reach a cache that only the branch lists.
  private entries: Readonly<Record<string, CacheEntryConfig>>;

  private readonly caches = new Map<string, NamedCache>();

  private unsubscribe: (() => void) | undefined;

  private stopGaps: (() => void) | undefined;

  public async resolve(): Promise<void> {
    this.maxTtlMs = parseDuration(this.MaxTtl, 'cache.maxTtl');
    this.entries = this.Configured;
    this.bus = await resolveNamedService(this.Container, 'cache.bus', TagBus, { default: preferredTagBus });
    this.unsubscribe = this.bus.subscribe((bumps) => {
      // A bus that delivers to a snapshot of its subscribers may still call a service disposed during the delivery.
      if (this.unsubscribe !== undefined) void this.apply(bumps);
    });
    this.stopGaps = this.bus.onGap(() => {
      void this.clearLocal();
    });
    await super.resolve();
  }

  public async dispose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.stopGaps?.();
    this.stopGaps = undefined;
    await super.dispose();
  }

  public cache(name = DEFAULT_CACHE): Cache {
    return this.named(name);
  }

  /** Own keys only: a name such as 'constructor' must not find a member of Object.prototype. */
  public isConfigured(name: string): boolean {
    return Object.hasOwn(this.entries, name);
  }

  /** The settings of the cache `name`; throws CacheConfigError for a name that cache.caches does not list. */
  public settings(name: string): CacheSettings {
    if (!this.isConfigured(name)) throw new CacheConfigError(`cache '${name}' is not configured; add it under cache.caches.${name}`);
    const entry = this.entries[name];
    return {
      name,
      store: entry.store,
      maxEntries: entry.maxEntries,
      maxBytes: entry.maxBytes,
      maxTtlMs: this.maxTtlMs,
      consistency: entry.consistency,
      breakerFailures: this.BreakerFailures,
      breakerResetMs: parseDuration(this.BreakerResetAfter, 'cache.breaker.resetAfter'),
      raw: entry,
    };
  }

  public async openStore(name: string): Promise<OpenedStore> {
    const settings = this.settings(name);
    try {
      const store = await resolveNamedService(this.Container, `cache.caches.${name}.store`, CacheStore);
      await store.configure(settings, this.Container);
      return { store, settings };
    } catch (error) {
      // A wrong name is a mistake to report, not an outage to read as a miss.
      throw error instanceof InvalidOption ? new CacheConfigError(`cache '${name}': ${error.message}`, error) : error;
    }
  }

  /**
   * Bumps `tags` here at once, then publishes the bumps. The bus delivers them back to this process too and they are
   * applied again: a bus that delivers after a commit thereby invalidates what was filled before it.
   */
  public async invalidate(tags: readonly string[]): Promise<void> {
    if (tags.length === 0) return;
    const bumps = stampBumps(tags);
    await this.apply(bumps);
    try {
      await this.bus.publish(bumps);
    } catch (error) {
      Perf.count(CACHE_METRICS.error, 1, { op: 'publish' });
      try {
        this.Log.warn({ error, tags: bumps.length }, `cache: publishing ${bumps.length} tag bumps failed; other processes keep their entries until they end`);
      } catch {
        // A logger that cannot write must not make this an error of the caller.
      }
    }
  }

  /** Applies bumps to the store of every configured cache, also one this process never used. Never throws. */
  public async apply(bumps: readonly TagBump[]): Promise<void> {
    if (bumps.length === 0) return;
    // A shared store must hear a process that only writes, so the caches it opened are not enough.
    await Promise.all(Object.keys(this.entries).map((name) => this.named(name).applyBumps(bumps)));
  }

  /** Drops what every cache holds in this process's memory: the bus may have lost bumps (TagBus.onGap). */
  public async clearLocal(): Promise<void> {
    await Promise.all([...this.caches.values()].map((named) => named.clearLocal()));
  }

  private named(name: string): NamedCache {
    let named = this.caches.get(name);
    if (named === undefined) {
      named = new NamedCache(name, this);
      // An unlisted name throws on first use; kept, a name built per request would grow this map for good.
      if (this.isConfigured(name)) this.caches.set(name, named);
    }
    return named;
  }
}

class LazyCache extends Cache {
  constructor(
    public readonly name: string,
    private readonly container: IContainer,
  ) {
    super();
  }

  public async get<T>(key: string, options?: CacheReadOptions): Promise<T | undefined> {
    return (await this.target()).get<T>(key, options);
  }

  public async set<T>(key: string, value: T, options: CacheOptions): Promise<void> {
    return (await this.target()).set(key, value, options);
  }

  public async wrap<T>(key: string, options: CacheOptions, compute: () => Promise<T>): Promise<T> {
    return (await this.target()).wrap(key, options, compute);
  }

  public async lookup<T>(key: string, options: CacheOptions): Promise<CacheLookup<T>> {
    return (await this.target()).lookup<T>(key, options);
  }

  public async delete(key: string, options?: CacheReadOptions): Promise<void> {
    return (await this.target()).delete(key, options);
  }

  public async invalidate(tags: readonly string[], options?: CacheReadOptions): Promise<void> {
    return (await this.target()).invalidate(tags, options);
  }

  public override async versions(tags: readonly string[], options?: CacheReadOptions): Promise<readonly string[] | undefined> {
    return (await this.target()).versions(tags, options);
  }

  private async target(): Promise<Cache> {
    const service = await this.container.resolve(CacheService);
    return service.cache(this.name);
  }
}

/** The cache `name` of the CacheService in `container`; nothing resolves until the first call, so this may run at module load. */
export function cache(name = DEFAULT_CACHE, container: IContainer = DI.RootContainer): Cache {
  return new LazyCache(name, container);
}
