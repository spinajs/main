import { resolveNamedService } from '@spinajs/configuration';
import { Injectable, NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { CacheStore } from './contracts.js';
import type { CacheEntry, CacheSettings, CacheStoreRead, CacheStoreReadOptions, TagBump } from './contracts.js';
import { CacheConfigError } from './errors.js';
import { GuardedStore } from './guarded-store.js';
import { MemoryCacheStore } from './memory-store.js';
import { RefusedBumps } from './refused-bumps.js';

// No store answers a version that is empty or contains '|', so the first '|' ends the upper part.
const SEP = '|';
const UNREAD = '';

function split(version: string): [string, string] {
  const at = version.indexOf(SEP);
  return at < 0 ? [version, UNREAD] : [version.slice(0, at), version.slice(at + 1)];
}

const alive = (entry: CacheEntry, now: number): boolean => now - entry.storedAt < entry.ttlMs + entry.swrMs;

// By age and not "the lower tier wins": it may have refused the write of the newer entry.
const winsOver = (near: CacheStoreRead, far: CacheStoreRead | undefined): boolean => far === undefined || (far.valid && near.entry.storedAt >= far.entry.storedAt);

/** A MemoryCacheStore in front of a shared store. Versions are '<upper>|<lower>'; an unread lower part keeps the entry in the upper tier alone. */
@NewInstance()
@Injectable(CacheStore)
export class TieredCacheStore extends CacheStore {
  private upper: MemoryCacheStore;
  private lower: GuardedStore;
  private labels: Record<string, string>;

  public async configure(settings: CacheSettings, container: IContainer): Promise<void> {
    const path = `cache.caches.${settings.name}`;
    const upper = await resolveNamedService(container, `${path}.upper`, CacheStore, { default: MemoryCacheStore });
    if (!(upper instanceof MemoryCacheStore)) throw new CacheConfigError(`${path}.upper: the upper tier must be a MemoryCacheStore`);
    const lower = await resolveNamedService(container, `${path}.lower`, CacheStore);
    if (lower instanceof TieredCacheStore) throw new CacheConfigError(`${path}.lower: a TieredCacheStore cannot be a tier`);
    await upper.configure(settings);
    await lower.configure(settings, container);
    this.useTiers(upper, lower, settings);
  }

  public useTiers(upper: MemoryCacheStore, lower: CacheStore, { name = '', breakerFailures = 5, breakerResetMs = 10_000, maxTtlMs = 3_600_000 }: Partial<CacheSettings> = {}): this {
    this.upper = upper;
    this.lower = new GuardedStore(lower, { name, breakerFailures, breakerResetMs }, new RefusedBumps(maxTtlMs), `cache ${name}, lower tier`);
    this.labels = { cache: name, tier: 'lower' };
    return this;
  }

  public async get(key: string, options: CacheStoreReadOptions = {}): Promise<CacheStoreRead | undefined> {
    if (options.consistency === 'strict') return this.lower.call('get', this.labels, (lower) => lower.get(key, options));
    const held = this.held(key);
    // From its ttl on, also inside the swr window, the lower tier is asked: another process may have refreshed the entry.
    if (held !== undefined && Date.now() - held.entry.storedAt < held.entry.ttlMs) return held;
    const epoch = this.upper.epoch;
    const far = await this.lower.call('get', this.labels, (lower) => lower.get(key, options));
    const kept = this.held(key);
    if (kept !== undefined && alive(kept.entry, Date.now()) && winsOver(kept, far)) return kept;
    // A bump, a delete or a set() that arrived during the read may postdate the lower tier's answer; the copy would hide it.
    // The copy keeps storedAt and the lifetime of the entry, so it ends when the entry does.
    if (far?.valid === true && this.upper.epoch === epoch && kept?.entry === held?.entry) this.upper.write(key, { ...far.entry, versions: this.upper.versionsNow(far.entry.tags) });
    return far;
  }

  private held(key: string): CacheStoreRead | undefined {
    const near = this.upper.read(key);
    return near?.valid === true ? near : undefined;
  }

  public async set(key: string, entry: CacheEntry): Promise<void> {
    const parts = entry.versions.map(split);
    this.upper.write(key, { ...entry, versions: parts.map(([near]) => near) });
    if (parts.some(([, far]) => far === UNREAD)) return;
    await this.lower.call('set', this.labels, (lower) => lower.set(key, { ...entry, versions: parts.map(([, far]) => far) }));
  }

  public async delete(key: string): Promise<void> {
    await this.upper.delete(key);
    await this.lower.call('delete', this.labels, (lower) => lower.delete(key));
    // A read during the lower delete may have copied the entry up again.
    await this.upper.delete(key);
  }

  public async versions(tags: readonly string[]): Promise<readonly string[]> {
    const near = this.upper.versionsNow(tags);
    const far = tags.length === 0 ? [] : await this.lower.call('versions', this.labels, (lower) => lower.versions(tags));
    return near.map((version, i) => `${version}${SEP}${far?.at(i) ?? UNREAD}`);
  }

  /** The lower tier is bumped whatever its breaker says; what it refuses is sent before it is used again. */
  public async bump(bumps: readonly TagBump[]): Promise<void> {
    this.upper.bumpNow(bumps);
    await this.lower.bump(bumps, this.labels);
    // A read during the lower bump may have copied an entry from before it up under the first bump's versions.
    this.upper.bumpNow(bumps);
  }

  /** The upper tier only: the lower tier is shared, and every process bumps it directly. */
  public async clearLocal(): Promise<void> {
    this.upper.clearNow();
  }
}
