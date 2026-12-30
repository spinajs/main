import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { ConfigurationBranchResolver } from '@spinajs/configuration';
import { Injectable, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CacheConfigError, CacheScope, CacheService, CacheStore, CacheValueNotSerializable, MemoryCacheStore, NamedCache, cache } from '../src/index.js';
import type { CacheEntry, CacheStoreRead } from '../src/index.js';

@NewInstance()
@Injectable(CacheStore)
class BrokenStore extends MemoryCacheStore {
  public async get(): Promise<CacheStoreRead | undefined> {
    throw new Error('store down');
  }
}

@NewInstance()
@Injectable(CacheStore)
class CountingStore extends MemoryCacheStore {
  public static bumped: string[] = [];

  public async bump(tags: readonly string[]): Promise<void> {
    CountingStore.bumped.push(...tags);
    await super.bump(tags);
  }
}

@NewInstance()
@Injectable(CacheStore)
class FlakyStore extends MemoryCacheStore {
  public static refuseBumps = false;
  public static gets = 0;

  public async get(key: string): Promise<CacheStoreRead | undefined> {
    FlakyStore.gets += 1;
    return super.get(key);
  }

  public async bump(tags: readonly string[]): Promise<void> {
    if (FlakyStore.refuseBumps) throw new Error('store down');
    await super.bump(tags);
  }
}

/** A shared store that this process cannot reach while `unreachable` is set; its entries outlive the process. */
@NewInstance()
@Injectable(CacheStore)
class LateStore extends CacheStore {
  public static backing = new MemoryCacheStore();
  public static unreachable = false;

  public async configure(): Promise<void> {
    if (LateStore.unreachable) throw new Error('connection refused');
  }

  public async get(key: string): Promise<CacheStoreRead | undefined> {
    return LateStore.backing.get(key);
  }

  public async set(key: string, entry: CacheEntry): Promise<void> {
    await LateStore.backing.set(key, entry);
  }

  public async delete(key: string): Promise<void> {
    await LateStore.backing.delete(key);
  }

  public async versions(tags: readonly string[]): Promise<readonly string[]> {
    return LateStore.backing.versions(tags);
  }

  public async bump(tags: readonly string[]): Promise<void> {
    await LateStore.backing.bump(tags);
  }
}

@NewInstance()
@Injectable(CacheStore)
class RefusingStore extends MemoryCacheStore {
  public async bump(): Promise<void> {
    throw new Error('store down');
  }
}

@NewInstance()
@Injectable(CacheStore)
class UnreachableStore extends MemoryCacheStore {
  public async configure(): Promise<void> {
    throw new Error('connection refused');
  }
}

class TenantScope extends CacheScope {
  public static current: string[] | null = [];
  public segments(): readonly string[] | null {
    return TenantScope.current;
  }
}

const CONFIG = { cache: { ttlJitter: 0, maxTtl: '10m', caches: { default: {}, reports: {}, broken: { store: BrokenStore.name }, missing: { store: 'NoSuchStore' }, counted: { store: CountingStore.name }, refusing: { store: RefusingStore.name }, unreachable: { store: UnreachableStore.name }, flaky: { store: FlakyStore.name }, late: { store: LateStore.name } } } };

function gate<T>(): { promise: Promise<T>; open: (value: T) => void } {
  let open: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('cache()', () => {
  let app: TestApp;
  let clock: sinon.SinonFakeTimers;

  beforeEach(async () => {
    app = await createTestApp({ config: CONFIG, register: (container) => container.register(TenantScope).as(CacheScope) });
    clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    TenantScope.current = [];
    CountingStore.bumped = [];
    FlakyStore.refuseBumps = false;
    FlakyStore.gets = 0;
    LateStore.backing = new MemoryCacheStore();
    LateStore.unreachable = false;
  });

  afterEach(async () => {
    sinon.restore();
    clock.restore();
    await app.dispose();
  });

  it('gives back a copy of what was set, under the default cache', async () => {
    const row = { id: 1, at: new Date(0) };
    await cache().set('k', row, { ttl: '1m' });
    const back = await cache('default').get<typeof row>('k');
    expect(back).to.deep.eq(row);
    expect(back).to.not.eq(row);
    expect(await cache().get('other')).to.eq(undefined);
  });

  // Fails when a decoded Buffer or typed array is a view of the stored bytes.
  it('keeps its bytes when a reader or the caller of set() changes theirs, also inside an object', async () => {
    const make = () => ({ blob: Buffer.from('secret'), nested: { numbers: new Float64Array([1, 2]) }, list: [new Map([['k', new Uint8Array([7])]])] });
    const given = make();
    await cache().set('bare', given.blob, { ttl: '1m' });
    await cache().set('object', given, { ttl: '1m' });
    given.blob.fill('*');
    given.nested.numbers.fill(0);

    const bare = await cache().get<Buffer>('bare');
    expect(bare).to.deep.eq(Buffer.from('secret'));
    bare?.fill('*');
    expect(await cache().get('bare')).to.deep.eq(Buffer.from('secret'));

    const read = await cache().get<ReturnType<typeof make>>('object');
    expect(read).to.deep.eq(make());
    read?.blob.fill('*');
    read?.nested.numbers.fill(0);
    read?.list[0].get('k')?.fill(0);
    expect(await cache().get('object')).to.deep.eq(make());
  });

  it('keeps its bytes when the caller of lookup() changes what it filled or was given', async () => {
    const options = { ttl: '1m' };
    const filled = Buffer.from('secret');
    const missed = await cache().lookup<Buffer>('k', options);
    if (missed.hit) throw new Error('expected a miss');
    await missed.fill(filled);
    filled.fill('*');
    const found = await cache().lookup<Buffer>('k', options);
    if (!found.hit) throw new Error('expected a hit');
    expect(found.value).to.deep.eq(Buffer.from('secret'));
    found.value.fill('*');
    expect(await cache().get('k')).to.deep.eq(Buffer.from('secret'));
  });

  it('drops an entry once one of its tags is invalidated, in every cache', async () => {
    await cache().set('a', 1, { ttl: '1m', tags: ['row:invoice:1'] });
    await cache('reports').set('b', 2, { ttl: '1m', tags: ['row:invoice:1', 'any:invoice'] });
    await cache().set('c', 3, { ttl: '1m', tags: ['row:invoice:2'] });
    await cache('reports').invalidate(['row:invoice:1']);
    expect([await cache().get('a'), await cache('reports').get('b'), await cache().get('c')]).to.deep.eq([undefined, undefined, 3]);
  });

  it('stores a value computed before an invalidation as already invalid', async () => {
    const miss = await cache().lookup<number>('k', { ttl: '1m', tags: ['any:invoice'] });
    expect(miss.hit).to.eq(false);
    await cache().invalidate(['any:invoice']);
    if (!miss.hit) await miss.fill(1);
    expect(await cache().get('k')).to.eq(undefined);
    const next = await cache().lookup<number>('k', { ttl: '1m', tags: ['any:invoice'] });
    if (!next.hit) await next.fill(2);
    expect(await cache().lookup<number>('k', { ttl: '1m' })).to.deep.include({ hit: true, value: 2, stale: false });
  });

  it('expires an entry after its ttl and caps every ttl at cache.maxTtl', async () => {
    await cache().set('short', 1, { ttl: '1m' });
    await cache().set('long', 2, { ttl: '1h' });
    clock.tick(60_000);
    expect(await cache().get('short')).to.eq(undefined);
    clock.tick(539_999);
    expect(await cache().get('long')).to.eq(2);
    clock.tick(1);
    expect(await cache().get('long')).to.eq(undefined);
  });

  it('throws for a ttl not above 0, a value v8 would change, an unknown cache and an unknown store', async () => {
    expect(await rejection(cache().set('k', 1, { ttl: 0 }))).to.be.instanceOf(InvalidArgument);
    expect(await rejection(cache().set('k', { fn: () => 1 }, { ttl: '1m' }))).to.be.instanceOf(CacheValueNotSerializable);
    expect(await rejection(cache('nope').get('k'))).to.be.instanceOf(CacheConfigError);
    // Fails when a cache name is looked up on the plain object, which finds Object.prototype.constructor.
    expect(await rejection(cache('constructor').get('k'))).to.be.instanceOf(CacheConfigError);
    expect(await rejection(cache('missing').get('k'))).to.be.instanceOf(CacheConfigError);
  });

  it('keys every entry by the CacheScope segments, and caches nothing where a scope answers null', async () => {
    TenantScope.current = ['t1'];
    await cache().set('k', 't1', { ttl: '1m' });
    TenantScope.current = ['t2'];
    expect(await cache().get('k')).to.eq(undefined);
    await cache().set('k', 't2', { ttl: '1m' });
    TenantScope.current = ['t1'];
    expect(await cache().get('k')).to.eq('t1');
    TenantScope.current = null;
    let runs = 0;
    const compute = async (): Promise<number> => (runs += 1);
    await cache().wrap('w', { ttl: '1m' }, compute);
    await cache().wrap('w', { ttl: '1m' }, compute);
    expect(runs).to.eq(2);
    expect(await cache().get('k')).to.eq(undefined);

    const writes = [sinon.spy(MemoryCacheStore.prototype, 'set'), sinon.spy(MemoryCacheStore.prototype, 'delete')];
    await cache().set('k', 'unscoped', { ttl: '1m' });
    const missed = await cache().lookup<string>('k', { ttl: '1m' });
    if (!missed.hit) await missed.fill('unscoped');
    await cache().delete('k');
    expect([missed.hit, ...writes.map((write) => write.callCount)]).to.deep.eq([false, 0, 0]);
    TenantScope.current = ['t1'];
    expect(await cache().get('k')).to.eq('t1');
  });

  it('reads a store failure as a miss and still returns the computed value', async () => {
    let runs = 0;
    const value = await cache('broken').wrap('k', { ttl: '1m' }, async () => {
      runs += 1;
      return 'fresh';
    });
    expect([value, runs]).to.deep.eq(['fresh', 1]);
    expect(await cache('broken').get('k')).to.eq(undefined);
  });

  it('computes on a miss and serves the stored value afterwards', async () => {
    let runs = 0;
    const compute = async (): Promise<number> => (runs += 1);
    expect(await cache().wrap('k', { ttl: '1m' }, compute)).to.eq(1);
    expect(await cache().wrap('k', { ttl: '1m' }, compute)).to.eq(1);
    expect(runs).to.eq(1);
  });

  // Fails when a forgotten version reads as a fixed '0' and the lifetime counts from the write.
  it('keeps a value computed before an invalidation invalid for the whole of its life', async () => {
    const miss = await cache().lookup<number>('k', { ttl: '10m', tags: ['any:invoice'] });
    clock.tick(1000);
    await cache().invalidate(['any:invoice']);
    clock.tick(1000);
    if (!miss.hit) await miss.fill(1);
    clock.tick(599_500);
    // A bump makes the memory store forget the versions it has not used for maxTtl.
    await cache().invalidate(['any:other']);
    expect(await cache().get('k')).to.eq(undefined);
  });

  // Fails when the lifetime counts from the write: the entry would live until nine minutes from now.
  it('ends an entry cache.maxTtl after its versions were read, however late it was filled', async () => {
    const miss = await cache().lookup<number>('k', { ttl: '10m', tags: ['any:t'] });
    clock.tick(540_000);
    if (!miss.hit) await miss.fill(1);
    expect(await cache().get('k')).to.eq(1);
    clock.tick(60_000);
    expect(await cache().get('k')).to.eq(undefined);
  });

  // Fails when the lifetime counts from the write: a slow computation would store an entry that lives a full maxTtl.
  it('ends an entry cache.maxTtl after its versions were read, however long wrap computed it', async () => {
    const slow = async (): Promise<number> => {
      clock.tick(540_000);
      return 1;
    };
    expect(await cache().wrap('k', { ttl: '10m', tags: ['any:t'] }, slow)).to.eq(1);
    expect(await cache().get('k')).to.eq(1);
    clock.tick(60_000);
    expect(await cache().get('k')).to.eq(undefined);

    const set = sinon.spy(MemoryCacheStore.prototype, 'set');
    await cache().wrap('j', { ttl: '10m' }, async () => clock.tick(600_000));
    expect(set.callCount, 'a value whose lifetime ended before it was computed').to.eq(0);
  });

  // Fails when a stale hit has no fill, when its fill reads the versions at fill time, or when the lookup deletes the entry.
  it('gives a stale lookup hit a fill that stores under the versions of that lookup and leaves the entry in place', async () => {
    const options = { ttl: '1m', swr: '1m', tags: ['any:t'] };
    await cache().set('k', 'old', options);
    clock.tick(60_000);
    const stale = await cache().lookup<string>('k', options);
    const other = await cache().lookup<string>('k', options);
    expect([stale.hit && stale.stale, other.hit && other.value]).to.deep.eq([true, 'old']);
    if (stale.hit) await stale.fill?.('new');
    const fresh = await cache().lookup<string>('k', options);
    expect(fresh).to.deep.eq({ hit: true, value: 'new', stale: false });
    clock.tick(60_000);
    const late = await cache().lookup<string>('k', options);
    await cache().invalidate(['any:t']);
    if (late.hit) await late.fill?.('from before the invalidation');
    expect(await cache().get('k')).to.eq(undefined);
  });

  // Fails when an invalidation reaches only the caches this process has read or written through.
  it('bumps the store of every configured cache, also one this process never used, and survives one it cannot open', async () => {
    await cache().invalidate(['any:t']);
    expect(CountingStore.bumped).to.include('any:t');
  });

  // Fails when the versions are read after compute() instead of before it.
  it('stores a value whose computation an invalidation overlapped as already invalid', async () => {
    const started = gate<void>();
    const value = gate<string>();
    const first = cache().wrap('k', { ttl: '1m', tags: ['any:t'] }, () => {
      started.open();
      return value.promise;
    });
    await started.promise;
    await cache().invalidate(['any:t']);
    value.open('old');
    expect(await first).to.eq('old');
    expect(await cache().get('k')).to.eq(undefined);
  });

  it('resolves an invalidation that one store refuses, and still bumps the others', async () => {
    await cache().set('k', 1, { ttl: '1m', tags: ['any:t'] });
    await cache().invalidate(['any:t']);
    expect([await cache().get('k'), CountingStore.bumped]).to.deep.eq([undefined, ['any:t']]);
  });

  // Fails when the list of caches is read anew for each call: outside the branch it lacks the cache 'eu'.
  it('invalidates a cache that only a configuration branch lists, also from outside that branch', async () => {
    let branch: string | undefined = 'region:eu';
    class RegionResolver extends ConfigurationBranchResolver {
      public readonly priority = 50;

      public current(): string | undefined {
        return branch;
      }
    }
    const child = await createTestApp({
      scope: 'child',
      config: { cache: { ttlJitter: 0 }, $branches: { 'region:eu': { cache: { caches: { eu: { store: 'MemoryCacheStore' } } } } } },
      register: (container) => container.register(RegionResolver).as(ConfigurationBranchResolver),
    });
    try {
      const service = await child.resolve(CacheService);
      await service.cache('eu').set('k', 'old', { ttl: '1m', tags: ['any:t'] });
      expect(await service.cache('eu').get('k')).to.eq('old');
      branch = undefined;
      await service.invalidate(['any:t']);
      branch = 'region:eu';
      expect(await service.cache('eu').get('k')).to.eq(undefined);
    } finally {
      await child.dispose();
    }
  });

  it('makes its caches in its own container, so a child can replace them', async () => {
    class LoudCache extends NamedCache {
      public override get<T>(key: string): Promise<T | undefined> {
        return super.get<T>(key.toUpperCase());
      }
    }
    const child = await createTestApp({ scope: 'child', config: { cache: { ttlJitter: 0 } }, register: (container) => container.register(LoudCache).as(NamedCache) });
    try {
      const named = (await child.resolve(CacheService)).cache();
      await named.set('K', 1, { ttl: '1m' });
      expect([named instanceof LoudCache, await named.get('k'), cache() instanceof LoudCache]).to.deep.eq([true, 1, false]);
    } finally {
      await child.dispose();
    }
  });

  it('checks a cache name without opening its store, and names the caches entry that is missing', async () => {
    const service = await app.resolve(CacheService);
    expect(service.settings('missing')).to.include({ name: 'missing', store: 'NoSuchStore', maxTtlMs: 600_000, breakerFailures: 5, breakerResetMs: 10_000 });
    // Its open stores forget versions after the value of the start.
    app.config.set(['cache', 'maxTtl'], '1h');
    expect(service.settings('default').maxTtlMs).to.eq(600_000);
    for (const name of ['nope', 'constructor']) expect(() => service.settings(name)).to.throw(CacheConfigError, `add it under cache.caches.${name}`);
    const missing = await rejection(cache('missing').get('k'));
    expect(missing).to.be.instanceOf(CacheConfigError);
    expect((missing as Error).message).to.contain('cache \'missing\': cache.caches.missing.store "NoSuchStore": no CacheStore is registered under that name');
  });

  // Fails when a name the configuration does not list is kept (a name built per request then grows the service for
  // good), and when a listed one is built again on every call (it would lose its state between calls).
  it('keeps no cache for a name the configuration does not list, and one cache for each name it lists', async () => {
    const service = await app.resolve(CacheService);
    const names = ['constructor', '__proto__', ...Array.from({ length: 200 }, (_, i) => `report-of-acme/${i}`)];
    for (const name of names) {
      expect(() => service.cache(name)).to.not.throw();
      expect(await rejection(cache(name).get('k'))).to.be.instanceOf(CacheConfigError);
      expect(service.cache(name)).to.not.eq(service.cache(name));
    }
    expect(service.cache('reports')).to.eq(service.cache('reports'));
    expect(service.cache()).to.eq(service.cache('default'));
  });

  it('reads a store that fails to open as a miss and still returns the computed value', async () => {
    expect(await cache('unreachable').wrap('k', { ttl: '1m' }, async () => 'fresh')).to.eq('fresh');
    await cache('unreachable').set('k', 1, { ttl: '1m' });
    expect(await cache('unreachable').get('k')).to.eq(undefined);
  });

  // Fails without the replay (the old entry is served once the store answers) and when the store is used meanwhile.
  it('neither reads nor writes a store that refused a bump until the bump was sent, then reads the old entry as invalid', async () => {
    await cache('flaky').set('k', 1, { ttl: '1m', tags: ['any:t'] });
    FlakyStore.refuseBumps = true;
    await cache('flaky').invalidate(['any:t']);
    const reads = FlakyStore.gets;
    expect(await cache('flaky').get('k')).to.eq(undefined);
    await cache('flaky').set('j', 2, { ttl: '1m' });
    expect(FlakyStore.gets).to.eq(reads);
    FlakyStore.refuseBumps = false;
    expect(await cache('flaky').get('j')).to.eq(undefined);
    expect(await cache('flaky').get('k')).to.eq(undefined);
  });

  // Fails when a bump that comes while others are kept is only sent: its refusal loses it, and the store serves the
  // entry of that tag once it answers.
  it('keeps a second bump the store refuses while the first is kept', async () => {
    await cache('flaky').set('a', 1, { ttl: '1m', tags: ['any:a'] });
    await cache('flaky').set('b', 2, { ttl: '1m', tags: ['any:b'] });
    FlakyStore.refuseBumps = true;
    await cache('flaky').invalidate(['any:a']);
    await cache('flaky').invalidate(['any:b']);
    FlakyStore.refuseBumps = false;
    expect([await cache('flaky').get('a'), await cache('flaky').get('b')]).to.deep.eq([undefined, undefined]);
  });

  // Fails when a bump that came while the store could not be opened is lost: the store, opened later, serves the old entry.
  it('sends a bump that came while its store could not be opened before the store is used', async () => {
    await cache('late').set('k', 1, { ttl: '1m', tags: ['any:t'] });
    await app.dispose();
    app = await createTestApp({ config: CONFIG, register: (container) => container.register(TenantScope).as(CacheScope) });
    LateStore.unreachable = true;
    await cache().invalidate(['any:t']);
    LateStore.unreachable = false;
    expect(await cache('late').get('k')).to.eq(undefined);
  });
});
