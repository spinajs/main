import { Config } from '@spinajs/configuration';
import { Autoinject, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Perf } from '@spinajs/log-common';
import { once, parseDuration } from '@spinajs/util';
import { decodeValue, encodeValue } from './codec.js';
import { Cache } from './contracts.js';
import type { CacheEntry, CacheHit, CacheLayer, CacheLookup, CacheOptions, CacheReadOptions, CacheSettings, CacheStore } from './contracts.js';
import { GuardedStore } from './guarded-store.js';
import { CacheKeys } from './keys.js';
import { CACHE_METRICS } from './metrics.js';
import type { CacheMetric } from './metrics.js';
import { SingleFlight } from './single-flight.js';
import { markCacheSpan } from './trace.js';

/** What a NamedCache needs from the CacheService that made it. */
export interface CacheHost {
  /** cache.maxTtl in milliseconds. */
  readonly maxTtlMs: number;
  /** Throws CacheConfigError for a name that is not configured. */
  settings(name: string): CacheSettings;
  openStore(name: string): Promise<CacheStore>;
  invalidate(tags: readonly string[]): Promise<void>;
}

interface Lifetime {
  readonly ttlMs: number;
  readonly swrMs: number;
}

/** The tags of a call, their versions and when these were read. */
interface Reading {
  readonly tags: readonly string[];
  readonly versions: readonly string[];
  readonly at: number;
  /** The epoch of the store before the versions were read. */
  readonly epoch: number | undefined;
}

interface Produced<T> {
  readonly value: T;
  readonly bytes: Uint8Array;
}

// Perf labels must stay few: a caller's string never becomes one.
const LAYERS: ReadonlySet<string> = new Set<CacheLayer>(['app', 'orm', 'http']);

/** One named cache of a CacheService. A store failure is counted, logged and read as a miss; misuse is thrown. */
@NewInstance()
export class NamedCache extends Cache {
  @Autoinject()
  protected Keys: CacheKeys;

  @Config('cache.ttlJitter')
  protected TtlJitter: number;

  // On first use: a name that is not configured must fail there, not when the cache is made.
  private readonly settings = once(() => this.host.settings(this.name));
  private readonly store = once(() => new GuardedStore(() => this.host.openStore(this.name), this.settings(), `cache ${this.name}`));

  private readonly flights = new SingleFlight<Produced<unknown>>();

  constructor(
    public readonly name: string,
    private readonly host: CacheHost,
    /** The `cache` label of its metrics; not the name when the configuration does not list it. */
    private readonly label = name,
  ) {
    super();
  }

  public async get<T>(key: string, options: CacheReadOptions = {}): Promise<T | undefined> {
    const storeKey = this.key(key, options);
    if (storeKey === null) return undefined;
    const found = await this.read<T>(storeKey, options);
    return this.outcome(found !== undefined && !found.stale ? found : undefined, options, [])?.value;
  }

  public async set<T>(key: string, value: T, options: CacheOptions): Promise<void> {
    const life = this.lifetime(options);
    const bytes = encodeValue(value);
    const storeKey = this.key(key, options);
    if (storeKey === null) return;
    const reading = await this.versionsOf(options.tags ?? [], options);
    this.flights.forget(storeKey);
    if (reading !== undefined) await this.save(storeKey, bytes, reading, life, options);
  }

  public async wrap<T>(key: string, options: CacheOptions, compute: () => Promise<T>): Promise<T> {
    const life = this.lifetime(options);
    const storeKey = this.key(key, options);
    if (storeKey === null) return compute();
    const found = this.outcome(await this.read<T>(storeKey, options), options, options.tags ?? []);
    if (found === undefined) return this.computeOnce(storeKey, options, life, compute);
    if (found.stale) this.refresh(storeKey, options, life, compute);
    return found.value;
  }

  public async lookup<T>(key: string, options: CacheOptions): Promise<CacheLookup<T>> {
    const life = this.lifetime(options);
    const storeKey = this.key(key, options);
    if (storeKey === null) return { hit: false, fill: async () => undefined };
    const tags = options.tags ?? [];
    const found = this.outcome(await this.read<T>(storeKey, options), options, tags);
    if (found !== undefined && !found.stale) return found;
    const reading = await this.versionsOf(tags, options);
    // Claims nothing: the stale entry stays, and whoever calls fill() stores under the versions read here.
    const fill = async (value: T, late: readonly string[] = []): Promise<void> => {
      const bytes = encodeValue(value);
      const current = late.length === 0 ? reading : await this.withLateTags(reading, late, options);
      if (current !== undefined) await this.save(storeKey, bytes, current, life, options);
    };
    return found === undefined ? { hit: false, fill } : { ...found, fill };
  }

  public async delete(key: string, options: CacheReadOptions = {}): Promise<void> {
    const storeKey = this.key(key, options);
    if (storeKey === null) return;
    this.flights.forget(storeKey);
    await this.remove(storeKey, options);
  }

  public async invalidate(tags: readonly string[], options: CacheReadOptions = {}): Promise<void> {
    if (tags.length > 0) this.count(CACHE_METRICS.invalidate, options, {}, tags.length);
    await this.host.invalidate(tags);
  }

  public override async versions(tags: readonly string[], options: CacheReadOptions = {}): Promise<readonly string[] | undefined> {
    return tags.length === 0 ? [] : (await this.versionsOf(tags, options))?.versions;
  }

  /** Bumps the tags in this cache's store, which it opens when this process has not used the cache yet; open breaker or not. Never throws. */
  public async applyBumps(tags: readonly string[]): Promise<void> {
    if (tags.length > 0) await this.store().bump(tags, this.labels({}));
  }

  /** Drops what this cache's store holds in this process's memory, once the store is open. Never throws. */
  public async clearLocal(): Promise<void> {
    await this.store().clearLocal();
  }

  private key(key: string, options: CacheReadOptions): string | null {
    const storeKey = this.Keys.storeKey(this.name, key);
    if (storeKey === null) this.count(CACHE_METRICS.skip, options, { reason: 'scope' });
    return storeKey;
  }

  private lifetime(options: CacheOptions): Lifetime {
    const { maxTtlMs } = this.host;
    const ttl = parseDuration(options.ttl, 'ttl');
    if (!(ttl > 0)) throw new InvalidArgument(`ttl must be above 0, got ${String(options.ttl)}`, 'ttl');
    // Shortened, never lengthened, so maxTtl stays a hard cap of ttl + swr.
    const ttlMs = Math.max(1, Math.round(Math.min(ttl, maxTtlMs) * (1 - Math.random() * this.TtlJitter)));
    return { ttlMs, swrMs: parseDuration(options.swr ?? 0, 'swr') };
  }

  /** A valid entry younger than ttl + swr, decoded; undefined otherwise. An undecodable entry is deleted. */
  private async read<T>(storeKey: string, options: CacheReadOptions): Promise<CacheHit<T> | undefined> {
    const consistency = options.consistency ?? this.settings().consistency;
    const found = await this.store().call('get', this.labels(options), (store) => store.get(storeKey, { consistency }));
    if (found === undefined || !found.valid) return undefined;
    const age = Date.now() - found.entry.storedAt;
    if (age >= found.entry.ttlMs + found.entry.swrMs) return undefined;
    try {
      return { hit: true, value: decodeValue<T>(found.entry.value), stale: age >= found.entry.ttlMs };
    } catch (error) {
      this.store().failed('decode', this.labels(options), error);
      await this.remove(storeKey, options);
      return undefined;
    }
  }

  /** Counts the outcome of a read and marks the active span with it. */
  private outcome<T>(found: CacheHit<T> | undefined, options: CacheReadOptions, tags: readonly string[]): CacheHit<T> | undefined {
    const metric: CacheMetric = found === undefined ? CACHE_METRICS.miss : found.stale ? CACHE_METRICS.stale : CACHE_METRICS.hit;
    this.count(metric, options);
    markCacheSpan(this.name, found !== undefined, tags);
    return found;
  }

  /** `reading` was taken before compute(), so a bump during the computation leaves the stored entry invalid. */
  private async produce<T>(storeKey: string, options: CacheOptions, life: Lifetime, compute: () => Promise<T>, reading: Reading | undefined, newest = (): boolean => true): Promise<Produced<T>> {
    const value = await Perf.measure(CACHE_METRICS.compute, compute, { labels: this.labels(options) });
    const bytes = encodeValue(value);
    // Only the key's running computation stores: an older one most often read versions a bump has moved since, and its entry would displace a valid one.
    if (reading !== undefined && newest()) await this.save(storeKey, bytes, reading, life, options);
    return { value, bytes };
  }

  /** Joins the running computation of the key when it read the same versions, else starts one; a joiner decodes its own copy. */
  private async computeOnce<T>(storeKey: string, options: CacheOptions, life: Lifetime, compute: () => Promise<T>): Promise<T> {
    const reading = await this.versionsOf(options.tags ?? [], options);
    // Without versions nobody can tell whether a running computation began before a bump.
    if (reading === undefined) return (await this.produce(storeKey, options, life, compute, undefined)).value;
    const running = this.flights.running(storeKey, this.readingKey(reading));
    if (running !== undefined) return decodeValue<T>((await running).bytes);
    return (await this.launch(storeKey, options, life, compute, reading)).value;
  }

  /** Starts one background refresh of a stale key; a failure is logged and the stale entry stays until its window ends. */
  private refresh<T>(storeKey: string, options: CacheOptions, life: Lifetime, compute: () => Promise<T>): void {
    void this.refreshOnce(storeKey, options, life, compute).catch((error: unknown) => this.store().failed('refresh', this.labels(options), error));
  }

  private async refreshOnce<T>(storeKey: string, options: CacheOptions, life: Lifetime, compute: () => Promise<T>): Promise<void> {
    const reading = await this.versionsOf(options.tags ?? [], options);
    if (reading === undefined || this.flights.running(storeKey, this.readingKey(reading)) !== undefined) return;
    await this.launch(storeKey, options, life, compute, reading);
  }

  private launch<T>(storeKey: string, options: CacheOptions, life: Lifetime, compute: () => Promise<T>, reading: Reading): Promise<Produced<T>> {
    return this.flights.start(storeKey, this.readingKey(reading), (newest) => this.produce(storeKey, options, life, compute, reading, newest));
  }

  private readingKey({ tags, versions }: Reading): string {
    return JSON.stringify([tags, versions]);
  }

  private async versionsOf(tags: readonly string[], options: CacheReadOptions): Promise<Reading | undefined> {
    const at = Date.now();
    return this.store().call('versions', this.labels(options), async (store) => {
      const { epoch } = store;
      return { tags, versions: await store.versions(tags), at, epoch };
    });
  }

  /** `reading` with the versions of `late` too; undefined when a bump since then may have been of one of them. */
  private async withLateTags(reading: Reading | undefined, late: readonly string[], options: CacheReadOptions): Promise<Reading | undefined> {
    if (reading?.epoch === undefined) return undefined;
    const tags = [...new Set([...reading.tags, ...late])];
    return this.store().call('versions', this.labels(options), async (store) => {
      const versions = await store.versions(tags);
      // Compared after the versions: a bump that comes later moves one of them.
      return store.epoch === reading.epoch ? { ...reading, tags, versions } : undefined;
    });
  }

  private async save(storeKey: string, bytes: Uint8Array, reading: Reading, life: Lifetime, options: CacheReadOptions): Promise<void> {
    const now = Date.now();
    // Counted from the reading, so maxTtl bounds every bump a store missed, however long the computation took.
    const left = this.host.maxTtlMs - (now - reading.at);
    if (left <= 0) return;
    const ttlMs = Math.min(life.ttlMs, left);
    const entry: CacheEntry = { value: bytes, tags: reading.tags, versions: reading.versions, storedAt: now, ttlMs, swrMs: Math.min(life.swrMs, left - ttlMs) };
    const stored = await this.store().call('set', this.labels(options), async (store) => {
      await store.set(storeKey, entry);
      return true;
    });
    if (stored === true) this.count(CACHE_METRICS.store, options);
  }

  private async remove(storeKey: string, options: CacheReadOptions): Promise<void> {
    await this.store().call('delete', this.labels(options), (store) => store.delete(storeKey));
  }

  private labels(options: CacheReadOptions): Record<string, string> {
    const layer = options.layer !== undefined && LAYERS.has(options.layer) ? options.layer : 'app';
    return { cache: this.label, layer };
  }

  private count(metric: CacheMetric, options: CacheReadOptions, extra: Record<string, string> = {}, delta = 1): void {
    Perf.count(metric, delta, { ...this.labels(options), ...extra });
  }
}
