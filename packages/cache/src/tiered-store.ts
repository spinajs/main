import { Injectable, NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { Breaker } from './breaker.js';
import { CacheStore } from './contracts.js';
import type { CacheEntry, CacheSettings, CacheStoreRead, CacheStoreReadOptions, TagBump } from './contracts.js';
import { CacheConfigError } from './errors.js';
import { MemoryCacheStore } from './memory-store.js';
import { CACHE_METRICS } from './metrics.js';
import { RefusedBumps } from './refused-bumps.js';
import { resolveStore } from './settings.js';

// No store answers a version that is empty or contains '|', so the first '|' ends the upper part.
const SEP = '|';
const UNREAD = '';

function split(version: string): [string, string] {
  const at = version.indexOf(SEP);
  return at < 0 ? [version, UNREAD] : [version.slice(0, at), version.slice(at + 1)];
}

const alive = (entry: CacheEntry, now: number): boolean => now - entry.storedAt < entry.ttlMs + entry.swrMs;

/** A MemoryCacheStore in front of a shared store. Versions are '<upper>|<lower>'; an unread lower part keeps the entry in the upper tier alone. */
@NewInstance()
@Injectable(CacheStore)
export class TieredCacheStore extends CacheStore {
  @Logger('cache')
  protected Log: Log;

  private upper: MemoryCacheStore;
  private lower: CacheStore;
  private breaker: Breaker;
  private cacheName = '';
  private refused: RefusedBumps;

  public async configure(settings: CacheSettings, container: IContainer): Promise<void> {
    const path = `cache.caches.${settings.name}`;
    const upperName = typeof settings.raw.upper === 'string' ? settings.raw.upper : 'MemoryCacheStore';
    const lowerName = settings.raw.lower;
    if (typeof lowerName !== 'string') throw new CacheConfigError(`${path}.lower: a TieredCacheStore needs the name of its shared store`);
    const upper = await resolveStore(container, upperName, `${path}.upper`);
    if (!(upper instanceof MemoryCacheStore)) throw new CacheConfigError(`${path}.upper '${upperName}': the upper tier must be a MemoryCacheStore`);
    const lower = await resolveStore(container, lowerName, `${path}.lower`);
    if (lower instanceof TieredCacheStore) throw new CacheConfigError(`${path}.lower '${lowerName}': a TieredCacheStore cannot be a tier`);
    await upper.configure(settings);
    await lower.configure(settings, container);
    this.useTiers(upper, lower, new Breaker(settings.breakerFailures, settings.breakerResetMs), settings.name, settings.maxTtlMs);
  }

  public useTiers(upper: MemoryCacheStore, lower: CacheStore, breaker = new Breaker(5, 10_000), cacheName = '', maxTtlMs = 3_600_000): this {
    this.upper = upper;
    this.lower = lower;
    this.breaker = breaker;
    this.cacheName = cacheName;
    this.refused = new RefusedBumps(maxTtlMs);
    return this;
  }

  public async get(key: string, options: CacheStoreReadOptions = {}): Promise<CacheStoreRead | undefined> {
    if (options.consistency === 'strict') return this.fromLower('get', () => this.lower.get(key, options));
    const near = this.upper.read(key);
    // An upper entry past its life is not served: the lower tier may hold a newer one.
    if (near?.valid === true && alive(near.entry, Date.now())) return near;
    const epoch = this.upper.epoch;
    const far = await this.fromLower('get', () => this.lower.get(key, options));
    // A bump that arrived during the read may postdate the lower tier's answer; stamping the copy now would hide it.
    // The copy keeps storedAt and the lifetime of the entry, so it ends when the entry does.
    if (far?.valid === true && this.upper.epoch === epoch) this.upper.write(key, { ...far.entry, versions: this.upper.versionsNow(far.entry.tags) });
    return far;
  }

  public async set(key: string, entry: CacheEntry): Promise<void> {
    const parts = entry.versions.map(split);
    this.upper.write(key, { ...entry, versions: parts.map(([near]) => near) });
    if (parts.some(([, far]) => far === UNREAD)) return;
    await this.fromLower('set', () => this.lower.set(key, { ...entry, versions: parts.map(([, far]) => far) }));
  }

  public async delete(key: string): Promise<void> {
    await this.upper.delete(key);
    await this.fromLower('delete', () => this.lower.delete(key));
  }

  public async versions(tags: readonly string[]): Promise<readonly string[]> {
    const near = this.upper.versionsNow(tags);
    const far = tags.length === 0 ? [] : await this.fromLower('versions', () => this.lower.versions(tags));
    return near.map((version, i) => `${version}${SEP}${far?.at(i) ?? UNREAD}`);
  }

  /** The lower tier is bumped whatever its breaker says; what it refuses is sent before it is used again. */
  public async bump(bumps: readonly TagBump[]): Promise<void> {
    this.upper.bumpNow(bumps);
    if (this.refused.pending) {
      this.refused.keep(bumps);
      await this.replayLower();
    } else {
      // Kept only once refused: reads while this bump is on its way still use the lower tier.
      try {
        await this.lower.bump(bumps);
      } catch (error) {
        this.refused.keep(bumps);
        this.lowerFailed('bump', error);
      }
    }
    // A read during the lower bump may have copied an entry from before it up under the first bump's versions.
    this.upper.bumpNow(bumps);
  }

  /** The upper tier only: the lower tier is shared, and every process bumps it directly. */
  public async clearLocal(): Promise<void> {
    this.upper.clearNow();
  }

  private async fromLower<R>(op: string, call: () => Promise<R>): Promise<R | undefined> {
    if (!this.breaker.allows()) {
      Perf.count(CACHE_METRICS.skip, 1, { cache: this.cacheName, tier: 'lower', reason: 'breaker' });
      return undefined;
    }
    if (this.refused.pending && !(await this.replayLower())) {
      Perf.count(CACHE_METRICS.skip, 1, { cache: this.cacheName, tier: 'lower', reason: 'refused' });
      return undefined;
    }
    try {
      const result = await call();
      this.breaker.succeeded();
      return result;
    } catch (error) {
      this.lowerFailed(op, error);
      return undefined;
    }
  }

  private async replayLower(): Promise<boolean> {
    try {
      return await this.refused.replay((bumps) => this.lower.bump(bumps));
    } catch (error) {
      this.lowerFailed('bump', error);
      return false;
    }
  }

  private lowerFailed(op: string, error: unknown): void {
    Perf.count(CACHE_METRICS.error, 1, { cache: this.cacheName, tier: 'lower', op });
    const opened = this.breaker.failed();
    const outcome = op === 'bump' ? 'kept; the lower tier is not used until it is sent' : opened ? 'it keeps failing and is not called for a while' : 'read as a miss';
    this.Log.warn({ cache: this.cacheName, op, error }, `cache ${this.cacheName}: lower tier ${op} failed; ${outcome}`);
  }
}
