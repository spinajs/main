import type { IContainer } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { parseDuration } from '@spinajs/util';
import { Breaker } from './breaker.js';
import { decodeValue, encodeValue } from './codec.js';
import { Cache } from './contracts.js';
import type { CacheEntry, CacheHit, CacheLayer, CacheLookup, CacheOptions, CacheReadOptions, CacheSettings, CacheStore, CacheStoreRead, TagBump } from './contracts.js';
import { CacheConfigError } from './errors.js';
import { cacheKey } from './keys.js';
import { CACHE_METRICS } from './metrics.js';
import type { CacheErrorOp, CacheMetric, CacheSkipReason } from './metrics.js';
import { RefusedBumps } from './refused-bumps.js';
import { scopeSegments } from './scope.js';
import { DEFAULT_CACHE } from './settings.js';
import type { CacheConfig } from './settings.js';
import { markCacheSpan } from './trace.js';

export interface OpenedStore {
  readonly store: CacheStore;
  readonly settings: CacheSettings;
}

/** What a NamedCache needs from the CacheService that made it. */
export interface CacheHost {
  readonly Container: IContainer;
  readonly config: CacheConfig;
  openStore(name: string): Promise<OpenedStore>;
  invalidate(tags: readonly string[]): Promise<void>;
}

interface Opened extends OpenedStore {
  readonly breaker: Breaker;
}

interface Lifetime {
  readonly ttlMs: number;
  readonly swrMs: number;
}

/** The versions of a call's tags and when they were read. */
interface Reading {
  readonly versions: readonly string[];
  readonly at: number;
}

interface Produced<T> {
  readonly value: T;
  readonly bytes: Uint8Array;
}

/** The running computation of a store key; `reading` names the tags and versions it read before it began. */
interface Flight {
  readonly reading: string;
  readonly seq: number;
  readonly done: Promise<{ readonly bytes: Uint8Array }>;
}

const readingKey = (tags: readonly string[], reading: Reading): string => JSON.stringify([tags, reading.versions]);

const NOTHING_TO_FILL = async (): Promise<void> => undefined;

// Perf labels must stay few: a caller's string never becomes one.
const LAYERS: ReadonlySet<string> = new Set<CacheLayer>(['app', 'orm', 'http']);

/** One named cache of a CacheService. A store failure is counted, logged and read as a miss; misuse is thrown. */
export class NamedCache extends Cache {
  @Logger('cache')
  protected Log: Log;

  private opening: Promise<Opened> | undefined;
  private openFailureLogged = false;
  private readonly inFlight = new Map<string, Flight>();
  private flights = 0;
  // On the cache, not on its opened store: a bump that came while the store could not be opened is owed to the next one.
  private readonly refused: RefusedBumps;

  constructor(
    public readonly name: string,
    private readonly host: CacheHost,
  ) {
    super();
    this.refused = new RefusedBumps(host.config.maxTtlMs);
  }

  public async get<T>(key: string, options: CacheReadOptions = {}): Promise<T | undefined> {
    const storeKey = await this.key(key, options);
    if (storeKey === null) return undefined;
    const found = await this.read<T>(storeKey, options);
    return this.outcome(found !== undefined && !found.stale ? found : undefined, options, [])?.value;
  }

  public async set<T>(key: string, value: T, options: CacheOptions): Promise<void> {
    const life = this.lifetime(options);
    const bytes = encodeValue(value);
    const storeKey = await this.key(key, options);
    if (storeKey === null) return;
    const tags = options.tags ?? [];
    const reading = await this.versionsOf(tags, options);
    if (reading !== undefined) await this.save(storeKey, bytes, tags, reading, life, options);
  }

  public async wrap<T>(key: string, options: CacheOptions, compute: () => Promise<T>): Promise<T> {
    const life = this.lifetime(options);
    const storeKey = await this.key(key, options);
    if (storeKey === null) return compute();
    const found = this.outcome(await this.read<T>(storeKey, options), options, options.tags ?? []);
    if (found === undefined) return this.computeOnce(storeKey, options, life, compute);
    if (found.stale) this.refresh(storeKey, options, life, compute);
    return found.value;
  }

  public async lookup<T>(key: string, options: CacheOptions): Promise<CacheLookup<T>> {
    const life = this.lifetime(options);
    const storeKey = await this.key(key, options);
    if (storeKey === null) return { hit: false, fill: NOTHING_TO_FILL };
    const tags = options.tags ?? [];
    const found = this.outcome(await this.read<T>(storeKey, options), options, tags);
    if (found !== undefined && !found.stale) return found;
    const reading = await this.versionsOf(tags, options);
    // Claims nothing: the stale entry stays, and whoever calls fill() stores under the versions read here.
    const fill = async (value: T): Promise<void> => {
      const bytes = encodeValue(value);
      if (reading !== undefined) await this.save(storeKey, bytes, tags, reading, life, options);
    };
    return found === undefined ? { hit: false, fill } : { ...found, fill };
  }

  public async delete(key: string, options: CacheReadOptions = {}): Promise<void> {
    const storeKey = await this.key(key, options);
    if (storeKey !== null) await this.remove(storeKey, options);
  }

  public async invalidate(tags: readonly string[], options: CacheReadOptions = {}): Promise<void> {
    if (tags.length > 0) this.count(CACHE_METRICS.invalidate, options, {}, tags.length);
    await this.host.invalidate(tags);
  }

  public override async versions(tags: readonly string[], options: CacheReadOptions = {}): Promise<readonly string[] | undefined> {
    return tags.length === 0 ? [] : (await this.versionsOf(tags, options))?.versions;
  }

  /** Bumps the tags in this cache's store, which it opens when this process has not used the cache yet; open breaker or not. Never throws. */
  public async applyBumps(bumps: readonly TagBump[]): Promise<void> {
    if (bumps.length === 0) return;
    let opened: Opened;
    try {
      opened = await this.opened();
    } catch (error) {
      if (error instanceof CacheConfigError) return this.unopenable(error);
      this.refused.keep(bumps);
      return this.failed('bump', {}, error);
    }
    // Not through guard(): a bump skipped by an open breaker would leave entries valid that are not.
    if (this.refused.pending) {
      this.refused.keep(bumps);
      await this.replayed(opened, {});
      return;
    }
    // Kept only once refused: reads while this bump is on its way still use the store.
    try {
      await opened.store.bump(bumps);
    } catch (error) {
      this.refused.keep(bumps);
      this.failed('bump', {}, error, opened);
    }
  }

  /** Drops what this cache's store holds in this process's memory, once the store is open. Never throws. */
  public async clearLocal(): Promise<void> {
    if (this.opening === undefined) return;
    const opened = await this.opening.catch(() => undefined);
    if (opened === undefined) return;
    try {
      await opened.store.clearLocal();
    } catch (error) {
      this.report({ error }, `cache ${this.name}: dropping its entries in memory failed`);
    }
  }

  private async opened(): Promise<Opened> {
    return this.opening ?? this.open();
  }

  /** The opened store, undefined when opening it failed; a configuration error is thrown. */
  private async usable(options: CacheReadOptions): Promise<Opened | undefined> {
    try {
      return await this.opened();
    } catch (error) {
      if (error instanceof CacheConfigError) throw error;
      return this.failed('open', options, error);
    }
  }

  private open(): Promise<Opened> {
    const opening = this.host.openStore(this.name).then(({ store, settings }): Opened => ({ store, settings, breaker: new Breaker(settings.breakerFailures, settings.breakerResetMs) }));
    this.opening = opening;
    // A failed opening is not kept: the next call opens again.
    void opening.catch(() => {
      if (this.opening === opening) this.opening = undefined;
    });
    return opening;
  }

  private async key(key: string, options: CacheReadOptions): Promise<string | null> {
    const segments = await scopeSegments(this.host.Container);
    if (segments !== null) return cacheKey(this.name, key, segments);
    this.skipped('scope', options);
    return null;
  }

  private lifetime(options: CacheOptions): Lifetime {
    const { maxTtlMs, ttlJitter } = this.host.config;
    const ttl = parseDuration(options.ttl, 'ttl');
    if (!(ttl > 0)) throw new InvalidArgument(`ttl must be above 0, got ${String(options.ttl)}`, 'ttl');
    // Shortened, never lengthened, so maxTtl stays a hard cap of ttl + swr.
    const ttlMs = Math.max(1, Math.round(Math.min(ttl, maxTtlMs) * (1 - Math.random() * ttlJitter)));
    return { ttlMs, swrMs: Math.min(parseDuration(options.swr ?? 0, 'swr'), maxTtlMs - ttlMs) };
  }

  /** A valid entry younger than ttl + swr, decoded; undefined otherwise. An undecodable entry is deleted. */
  private async read<T>(storeKey: string, options: CacheReadOptions): Promise<CacheHit<T> | undefined> {
    const opened = await this.usable(options);
    if (opened === undefined) return undefined;
    const { store, settings } = opened;
    const consistency = options.consistency ?? settings.consistency;
    const found = await this.guard<CacheStoreRead | undefined>(opened, 'get', options, undefined, () => store.get(storeKey, { consistency }));
    if (found === undefined || !found.valid) return undefined;
    const age = Date.now() - found.entry.storedAt;
    if (age >= found.entry.ttlMs + found.entry.swrMs) return undefined;
    try {
      return { hit: true, value: decodeValue<T>(found.entry.value), stale: age >= found.entry.ttlMs };
    } catch (error) {
      this.failed('decode', options, error);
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
    if (reading !== undefined && newest()) await this.save(storeKey, bytes, options.tags ?? [], reading, life, options);
    return { value, bytes };
  }

  /** Joins the running computation of the key when it read the same versions, else starts one; a joiner decodes its own copy. */
  private async computeOnce<T>(storeKey: string, options: CacheOptions, life: Lifetime, compute: () => Promise<T>): Promise<T> {
    const reading = await this.versionsOf(options.tags ?? [], options);
    // Without versions nobody can tell whether a running computation began before a bump.
    if (reading === undefined) return (await this.produce(storeKey, options, life, compute, undefined)).value;
    const running = this.joinable(storeKey, options, reading);
    if (running !== undefined) return decodeValue<T>((await running.done).bytes);
    return (await this.launch(storeKey, options, life, compute, reading)).value;
  }

  /** Starts one background refresh of a stale key; a failure is logged and the stale entry stays until its window ends. */
  private refresh<T>(storeKey: string, options: CacheOptions, life: Lifetime, compute: () => Promise<T>): void {
    void this.refreshOnce(storeKey, options, life, compute).catch((error: unknown) => this.failed('refresh', options, error));
  }

  private async refreshOnce<T>(storeKey: string, options: CacheOptions, life: Lifetime, compute: () => Promise<T>): Promise<void> {
    const reading = await this.versionsOf(options.tags ?? [], options);
    if (reading === undefined || this.joinable(storeKey, options, reading) !== undefined) return;
    await this.launch(storeKey, options, life, compute, reading);
  }

  private joinable(storeKey: string, options: CacheOptions, reading: Reading): Flight | undefined {
    const running = this.inFlight.get(storeKey);
    return running?.reading === readingKey(options.tags ?? [], reading) ? running : undefined;
  }

  /** Makes this computation the key's running one, replacing an older one; only the running one stores its entry. */
  private launch<T>(storeKey: string, options: CacheOptions, life: Lifetime, compute: () => Promise<T>, reading: Reading): Promise<Produced<T>> {
    this.flights += 1;
    const seq = this.flights;
    // newest() runs only after compute() settled, by which time the flight below is in the map unless it was replaced or freed.
    const done = this.produce(storeKey, options, life, compute, reading, () => this.inFlight.get(storeKey)?.seq === seq);
    const flight: Flight = { reading: readingKey(options.tags ?? [], reading), seq, done };
    this.inFlight.set(storeKey, flight);
    const free = (): void => {
      if (this.inFlight.get(storeKey) === flight) this.inFlight.delete(storeKey);
    };
    void done.then(free, free);
    return done;
  }

  private async versionsOf(tags: readonly string[], options: CacheReadOptions): Promise<Reading | undefined> {
    const opened = await this.usable(options);
    if (opened === undefined) return undefined;
    const at = Date.now();
    const versions = await this.guard<readonly string[] | undefined>(opened, 'versions', options, undefined, () => opened.store.versions(tags));
    return versions === undefined ? undefined : { versions, at };
  }

  private async save(storeKey: string, bytes: Uint8Array, tags: readonly string[], reading: Reading, life: Lifetime, options: CacheReadOptions): Promise<void> {
    const opened = await this.usable(options);
    if (opened === undefined) return;
    const now = Date.now();
    // Counted from the reading, so maxTtl bounds every bump a store missed, however long the computation took.
    const left = this.host.config.maxTtlMs - (now - reading.at);
    if (left <= 0) return;
    const ttlMs = Math.min(life.ttlMs, left);
    const entry: CacheEntry = { value: bytes, tags, versions: reading.versions, storedAt: now, ttlMs, swrMs: Math.min(life.swrMs, left - ttlMs) };
    const stored = await this.guard(opened, 'set', options, false, async () => {
      await opened.store.set(storeKey, entry);
      return true;
    });
    if (stored) this.count(CACHE_METRICS.store, options);
  }

  private async remove(storeKey: string, options: CacheReadOptions): Promise<void> {
    const opened = await this.usable(options);
    if (opened !== undefined) await this.guard(opened, 'delete', options, undefined, () => opened.store.delete(storeKey));
  }

  private async guard<R>(opened: Opened, op: CacheErrorOp, options: CacheReadOptions, fallback: R, call: () => Promise<R>): Promise<R> {
    if (!opened.breaker.allows()) {
      this.skipped('breaker', options);
      return fallback;
    }
    if (this.refused.pending && !(await this.replayed(opened, options))) {
      this.skipped('refused', options);
      return fallback;
    }
    try {
      const result = await call();
      opened.breaker.succeeded();
      return result;
    } catch (error) {
      this.failed(op, options, error, opened);
      return fallback;
    }
  }

  /** True once every bump the store refused was sent; until then the store is neither read nor written. */
  private async replayed(opened: Opened, options: CacheReadOptions): Promise<boolean> {
    try {
      return await this.refused.replay((bumps) => opened.store.bump(bumps));
    } catch (error) {
      this.failed('bump', options, error, opened);
      return false;
    }
  }

  /** `opened` is given for a failure of the store itself, which counts towards its breaker. */
  private failed(op: CacheErrorOp, options: CacheReadOptions, error: unknown, opened?: Opened): undefined {
    this.count(CACHE_METRICS.error, options, { op });
    const opening = opened?.breaker.failed() === true;
    const outcome = op === 'bump' ? 'kept; this store is not used until it is sent' : opening ? 'its store keeps failing and is skipped for a while' : 'read as a miss';
    this.report({ op, error }, `cache ${this.name}: ${op} failed; ${outcome}`);
    return undefined;
  }

  private skipped(reason: CacheSkipReason, options: CacheReadOptions): void {
    this.count(CACHE_METRICS.skip, options, { reason });
  }

  /** A store this process cannot open (its package is not imported here) misses every invalidation; said once. */
  private unopenable(error: unknown): undefined {
    if (!this.openFailureLogged) {
      this.openFailureLogged = true;
      this.report({ error }, `cache ${this.name}: its store cannot be opened in this process, so invalidations here do not reach it`);
    }
    return undefined;
  }

  /** Called where a failure was already answered as a miss: a logger that cannot write must not make it an error. */
  private report(fields: Record<string, unknown>, message: string): void {
    try {
      this.Log.warn({ cache: this.name, ...fields }, message);
    } catch {
      return;
    }
  }

  private labels(options: CacheReadOptions): Record<string, string> {
    // cache('<anything>') builds a NamedCache before its name is checked against the configuration.
    const configured = this.name === DEFAULT_CACHE || Object.hasOwn(this.host.config.caches, this.name);
    const layer = options.layer !== undefined && LAYERS.has(options.layer) ? options.layer : 'app';
    return { cache: configured ? this.name : 'unconfigured', layer };
  }

  private count(metric: CacheMetric, options: CacheReadOptions, extra: Record<string, string> = {}, delta = 1): void {
    Perf.count(metric, delta, { ...this.labels(options), ...extra });
  }
}
