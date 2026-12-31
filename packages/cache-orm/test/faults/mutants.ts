import sinon from 'sinon';
import { CacheService, CacheStore, DEFAULT_CACHE, NamedCache, stampBumps } from '@spinajs/cache';
import type { Cache, CacheEntry, CacheOptions, CacheStoreRead, CacheStoreReadOptions, TagBump } from '@spinajs/cache';
import type { BusEnvelope } from '@spinajs/message-bus';
import { FAULT_TTL_MS, FaultyPubSub, OutageStore } from './world.js';

// Broken implementations the fault suite must see fail (FX-1); none of them is product code.

/** A replica's client of the shared tier that forwards every call; a mutant overrides what it breaks. */
export abstract class ForwardingStore extends CacheStore {
  constructor(protected readonly tier: CacheStore) {
    super();
  }

  public get(key: string, options?: CacheStoreReadOptions): Promise<CacheStoreRead | undefined> {
    return this.tier.get(key, options);
  }

  public set(key: string, entry: CacheEntry): Promise<void> {
    return this.tier.set(key, entry);
  }

  public delete(key: string): Promise<void> {
    return this.tier.delete(key);
  }

  public versions(tags: readonly string[]): Promise<readonly string[]> {
    return this.tier.versions(tags);
  }

  public bump(bumps: readonly TagBump[]): Promise<void> {
    return this.tier.bump(bumps);
  }
}

/** M1b in the lower tier: a client that says a bump is done before the shared tier has it; it is sent once this client's next read has answered. */
export class EarlyAckClient extends ForwardingStore {
  private readonly unsent: Array<readonly TagBump[]> = [];

  public override bump(bumps: readonly TagBump[]): Promise<void> {
    this.unsent.push(bumps);
    return Promise.resolve();
  }

  public override async get(key: string, options?: CacheStoreReadOptions): Promise<CacheStoreRead | undefined> {
    const found = await this.tier.get(key, options);
    for (const bumps of this.unsent.splice(0)) await this.tier.bump(bumps);
    return found;
  }
}

/** M7c: tokens from a counter of the store without its instance id, so a store started again hands old tokens out again (plan A BET8-A-FX1). */
export class CountingStore extends OutageStore {
  private readonly countingTokens = new Map<string, string>();

  private countingIssued = 0;

  public override async versions(tags: readonly string[]): Promise<readonly string[]> {
    return tags.map((tag) => this.countingTokens.get(tag) ?? this.issue(tag));
  }

  public override async bump(bumps: readonly TagBump[]): Promise<void> {
    for (const { tag } of bumps) this.issue(tag);
  }

  private issue(tag: string): string {
    this.countingIssued += 1;
    const token = String(this.countingIssued);
    this.countingTokens.set(tag, token);
    return token;
  }
}

/** M6: plan A's first applyBumps, which skipped a cache this process had not read through yet (CA-03-F2). */
export class SkipUnopenedCache extends NamedCache {
  private used = false;

  public override async wrap<T>(key: string, options: CacheOptions, compute: () => Promise<T>): Promise<T> {
    this.used = true;
    return super.wrap(key, options, compute);
  }

  public override async applyBumps(bumps: readonly TagBump[]): Promise<void> {
    if (this.used) await super.applyBumps(bumps);
  }
}

/** M7: plan A's first K1. A tag it holds no version for reads '0', so once it lost a version an entry stored before the tag's first bump is valid again (CA-03-F1). */
export class ZeroOnLossStore extends OutageStore {
  private readonly naiveEntries = new Map<string, CacheEntry>();

  private readonly naiveVersions = new Map<string, number>();

  public override async get(key: string, options?: CacheStoreReadOptions): Promise<CacheStoreRead | undefined> {
    if (this.down) return super.get(key, options);
    const entry = this.naiveEntries.get(key);
    return entry === undefined ? undefined : { entry, valid: entry.tags.every((tag, i) => this.version(tag) === entry.versions[i]) };
  }

  public override async set(key: string, entry: CacheEntry): Promise<void> {
    if (this.down) return super.set(key, entry);
    this.naiveEntries.set(key, entry);
  }

  public override async delete(key: string): Promise<void> {
    if (this.down) return super.delete(key);
    this.naiveEntries.delete(key);
  }

  public override async versions(tags: readonly string[]): Promise<readonly string[]> {
    if (this.down) return super.versions(tags);
    return tags.map((tag) => this.version(tag));
  }

  public override async bump(bumps: readonly TagBump[]): Promise<void> {
    if (this.down) return super.bump(bumps);
    for (const { tag } of bumps) this.naiveVersions.set(tag, (this.naiveVersions.get(tag) ?? 0) + 1);
    // Clears the refusals a bump repairs; the naive maps above stay the versions this store answers.
    await super.bump(bumps);
  }

  public override async loseVersions(_tags: readonly string[]): Promise<void> {
    this.naiveVersions.clear();
  }

  private version(tag: string): string {
    return String(this.naiveVersions.get(tag) ?? 0);
  }
}

/** M7b: a store that mints a token on every read of a tag. Not the GET-then-SET race of two processes, which only Redis can run (CA3's server suite). */
export class TokenPerReadStore extends OutageStore {
  public override async versions(tags: readonly string[]): Promise<readonly string[]> {
    await Promise.resolve();
    this.bumpNow(stampBumps(tags));
    return this.versionsNow(tags);
  }
}

/** M9: a cache that keeps every entry an hour, whatever its ttl asks. */
export class IgnoresTtlCache extends NamedCache {
  public override wrap<T>(key: string, options: CacheOptions, compute: () => Promise<T>): Promise<T> {
    return super.wrap(key, { ...options, ttl: '1h' }, compute);
  }
}

/** M6s, CA-03-F2 in the service: apply() bumps only the caches some caller asked this service for since the stub. */
export function applyToAskedCachesOnly(): void {
  const asked = new Set<string>();
  const cacheOf = sinon.stub(CacheService.prototype, 'cache');
  cacheOf.callsFake(function (this: CacheService, name?: string): Cache {
    asked.add(name ?? DEFAULT_CACHE);
    return cacheOf.wrappedMethod.call(this, name);
  });
  const apply = sinon.stub(CacheService.prototype, 'apply');
  apply.callsFake(async function (this: CacheService, bumps: readonly TagBump[]): Promise<void> {
    for (const name of asked) {
      const named = cacheOf.wrappedMethod.call(this, name);
      if (named instanceof NamedCache) await named.applyBumps(bumps);
    }
  });
}

/** M10b: a client of the shared tier that reports a refused bump as taken, so nobody keeps it (plan A K22 defeated). */
export class SwallowsFailedBumps extends ForwardingStore {
  public override async bump(bumps: readonly TagBump[]): Promise<void> {
    try {
      await this.tier.bump(bumps);
    } catch {
      // the defect: the refusal is not passed on
    }
  }
}

/** M10: a pub/sub link that drops every publish once Date has passed one TTL, a loss no rule records: only a seed that keeps checking after an expiry meets it. */
export class LateLossPubSub extends FaultyPubSub {
  private readonly since = Date.now();

  public override async send(message: BusEnvelope): Promise<void> {
    if (Date.now() - this.since > FAULT_TTL_MS) return;
    await super.send(message);
  }
}

/** A client of the shared tier that hands an entry out as if stored now, so a replica's copy of it starts a lifetime of its own. */
export class RestampingClient extends ForwardingStore {
  public override async get(key: string, options?: CacheStoreReadOptions): Promise<CacheStoreRead | undefined> {
    const found = await this.tier.get(key, options);
    return found === undefined ? undefined : { ...found, entry: { ...found.entry, storedAt: Date.now() } };
  }
}
