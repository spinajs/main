import { AsyncService, Autoinject, Container, DI, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Configuration, resolveNamedService } from '@spinajs/configuration';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { stampBumps } from './bumps.js';
import { TagBus, preferredTagBus } from './bus.js';
import { Cache } from './contracts.js';
import type { CacheLookup, CacheOptions, CacheReadOptions, TagBump } from './contracts.js';
import { CACHE_METRICS } from './metrics.js';
import { NamedCache } from './named-cache.js';
import type { CacheHost, OpenedStore } from './named-cache.js';
import { DEFAULT_CACHE, cacheSettings, readCacheConfig, resolveStore } from './settings.js';
import type { CacheConfig } from './settings.js';

/** The caches of one container and their bus. cache() resolves it on first use. */
@Singleton()
@Injectable()
export class CacheService extends AsyncService implements CacheHost {
  @Autoinject(Container)
  public Container: IContainer;

  @Autoinject(Configuration)
  protected Configuration: Configuration;

  @Logger('cache')
  protected Log: Log;

  public config: CacheConfig;

  public bus: TagBus;

  private readonly caches = new Map<string, NamedCache>();

  private unsubscribe: (() => void) | undefined;

  private stopGaps: (() => void) | undefined;

  public async resolve(): Promise<void> {
    this.config = readCacheConfig(this.Configuration);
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

  public async openStore(name: string): Promise<OpenedStore> {
    const settings = cacheSettings(this.config, name);
    const store = await resolveStore(this.Container, settings.store, `cache.caches.${name}.store`);
    await store.configure(settings, this.Container);
    return { store, settings };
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
    // A shared store must hear a process that only writes, so the caches it opened are not enough. A name that is not
    // configured has no store to bump.
    const names = new Set([DEFAULT_CACHE, ...Object.keys(this.config.caches)]);
    await Promise.all([...names].map((name) => this.named(name).applyBumps(bumps)));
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
      if (name === DEFAULT_CACHE || Object.hasOwn(this.config.caches, name)) this.caches.set(name, named);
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
