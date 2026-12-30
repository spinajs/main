import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CacheConfigError, CacheScope, MemoryCacheStore, TieredCacheStore, cache } from '../src/index.js';
import type { CacheEntry, CacheStoreRead, CacheStoreReadOptions } from '../src/index.js';
import { REFUSED_BUMPS_CAP } from '../src/refused-bumps.js';
import { SharedTier, drain, startProcess, wire } from './support/processes.js';

/** Two replicas, each with its own upper tier, on one shared lower tier that stands in for Redis; no bus between them. */
function replicas(): { shared: MemoryCacheStore; aUpper: MemoryCacheStore; bUpper: MemoryCacheStore; a: TieredCacheStore; b: TieredCacheStore } {
  const shared = new MemoryCacheStore();
  const aUpper = new MemoryCacheStore();
  const bUpper = new MemoryCacheStore();
  return { shared, aUpper, bUpper, a: new TieredCacheStore().useTiers(aUpper, shared), b: new TieredCacheStore().useTiers(bUpper, shared) };
}

const entryOf = (value: number, tags: string[], versions: readonly string[]): CacheEntry => ({ value: new Uint8Array([value]), tags, versions, storedAt: Date.now(), ttlMs: 60_000, swrMs: 0 });

async function put(tier: TieredCacheStore, key: string, tags: string[], value: number): Promise<void> {
  await tier.set(key, entryOf(value, tags, await tier.versions(tags)));
}

function gate(): { held: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const held = new Promise<void>((resolve) => (open = resolve));
  return { held, open: () => open() };
}

const valueOf = (read: CacheStoreRead | undefined): number | undefined => (read?.valid === true ? read.entry.value[0] : undefined);
const EVENTUAL: CacheStoreReadOptions = { consistency: 'eventual' };
const STRICT: CacheStoreReadOptions = { consistency: 'strict' };
const TAGGED = { ttl: '1m', tags: ['any:t'] };
const TIERED = { store: 'TieredCacheStore', lower: 'SharedTier' };

const tenant = (id: string): new () => CacheScope => class TenantScope extends CacheScope { public segments(): readonly string[] { return [id]; } };
const rejection = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => new Error('expected a rejection'), (error: unknown) => error);

describe('TieredCacheStore', () => {
  afterEach(() => sinon.restore());

  it('eventual: reads what another replica stored through the shared tier, then from its own upper tier', async () => {
    const { shared, a, b } = replicas();
    await put(a, 'k', ['any:t'], 7);
    const lowerGet = sinon.spy(shared, 'get');
    expect([valueOf(await b.get('k', EVENTUAL)), valueOf(await b.get('k', EVENTUAL)), lowerGet.callCount]).to.deep.eq([7, 7, 1]);
  });

  it("eventual: serves another replica's invalidated value until the bump reaches it over the bus", async () => {
    const { a, b } = replicas();
    await put(a, 'k', ['any:t'], 7);
    expect(valueOf(await b.get('k', EVENTUAL))).to.eq(7);
    await a.bump(['any:t']);
    expect([valueOf(await a.get('k', EVENTUAL)), valueOf(await b.get('k', EVENTUAL))]).to.deep.eq([undefined, 7]);
    await b.bump(['any:t']);
    expect(valueOf(await b.get('k', EVENTUAL))).to.eq(undefined);
  });

  it("strict: reads every hit from the shared tier, so another replica's bump is seen at once", async () => {
    const { shared, a, b } = replicas();
    await put(a, 'k', ['any:t'], 7);
    expect(valueOf(await b.get('k', STRICT))).to.eq(7);
    await a.bump(['any:t']);
    const lowerGet = sinon.spy(shared, 'get');
    expect([valueOf(await b.get('k', STRICT)), lowerGet.callCount]).to.deep.eq([undefined, 1]);
  });

  it('does not keep a value it read from the shared tier while a bump arrived', async () => {
    const { shared, bUpper, a, b } = replicas();
    await put(a, 'k', ['any:t'], 7);
    const read = shared.get.bind(shared);
    sinon.stub(shared, 'get').callsFake(async (key: string) => {
      const found = await read(key);
      bUpper.bumpNow(['any:other']);
      return found;
    });
    expect([valueOf(await b.get('k', EVENTUAL)), bUpper.read('k')]).to.deep.eq([7, undefined]);
  });

  // In the last case the clock of the process that stored 7 is ahead, so 7 looks newer than the 8 set after it.
  it('does not put back an entry that was deleted, or replace one that was set, while it read the shared tier', async () => {
    for (const [change, ahead] of [['delete', 0], ['set', 0], ['set', 1000]] as const) {
      const { shared, bUpper, a, b } = replicas();
      await a.set('k', { ...entryOf(7, ['any:t'], await a.versions(['any:t'])), storedAt: Date.now() + ahead });
      const { held, open } = gate();
      const get = sinon.stub(shared, 'get');
      get.callsFake(async (key: string) => {
        const answer = await get.wrappedMethod.call(shared, key);
        await held;
        return answer;
      });
      const reading = b.get('k', EVENTUAL);
      await (change === 'delete' ? b.delete('k') : put(b, 'k', ['any:t'], 8));
      open();
      await reading;
      expect(valueOf(bUpper.read('k')), `${change}, ${ahead} ms ahead`).to.eq(change === 'delete' ? undefined : 8);
    }
  });

  // Fails when a tier is cleared only after the shared one: eventual reads would serve the entry for as long as that takes.
  it('drops its own entry at once on a delete or a bump, before the shared tier answers', async () => {
    for (const change of ['delete', 'bump'] as const) {
      const { shared, aUpper, a } = replicas();
      await put(a, 'k', ['any:t'], 7);
      const { held, open } = gate();
      sinon.stub(shared, change).returns(held);
      const changing = change === 'delete' ? a.delete('k') : a.bump(['any:t']);
      expect(valueOf(aUpper.read('k')), change).to.eq(undefined);
      open();
      await changing;
    }
  });

  // Fails when delete() clears the upper tier only before the shared one.
  it('does not keep an entry it copied up while the shared tier was deleting it', async () => {
    const { shared, bUpper, a, b } = replicas();
    await put(a, 'k', ['any:t'], 7);
    const { held, open } = gate();
    const remove = sinon.stub(shared, 'delete');
    remove.callsFake(async (key: string) => held.then(() => remove.wrappedMethod.call(shared, key)));
    const deleting = b.delete('k');
    expect(valueOf(await b.get('k', EVENTUAL))).to.eq(7);
    open();
    await deleting;
    expect(bUpper.read('k')).to.eq(undefined);
  });

  // Fails when the copy is stamped with the time of the copy: it would outlive the entry it copied by 30 s.
  it('copies an entry up with the lifetime it was stored with, so a copy taken later ends when the original does', async () => {
    const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const { shared, bUpper, a, b } = replicas();
    await put(a, 'k', ['any:t'], 7);
    clock.tick(30_000);
    expect(valueOf(await b.get('k', EVENTUAL))).to.eq(7);
    const life = (read: CacheStoreRead | undefined): number[] => [read?.entry.storedAt ?? -1, read?.entry.ttlMs ?? -1, read?.entry.swrMs ?? -1];
    expect(life(bUpper.read('k'))).to.deep.eq(life(shared.read('k')));
    clock.tick(29_999);
    expect(valueOf(await b.get('k', EVENTUAL))).to.eq(7);
    clock.tick(1);
    expect(await b.get('k', EVENTUAL)).to.eq(undefined);
  });

  // Fails when an entry past its ttl, but inside its swr window, is answered without a look at the shared tier.
  it('answers the newer of its own stale entry and the one of the shared tier', async () => {
    const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    for (const [older, newer] of [['b', 'a'], ['a', 'b']]) {
      const { shared, a, b } = replicas();
      const swr = async (tier: TieredCacheStore, value: number): Promise<void> => tier.set('k', { ...entryOf(value, ['any:t'], await tier.versions(['any:t'])), swrMs: 600_000 });
      await swr(older === 'a' ? a : b, 7);
      clock.tick(60_000);
      // B's write reaches its own tier only, as when the shared tier refuses it.
      const refuse = newer === 'b' ? sinon.stub(shared, 'set').rejects(new Error('down')) : undefined;
      await swr(newer === 'a' ? a : b, 8);
      refuse?.restore();
      if (newer === 'b') clock.tick(60_000);
      expect([valueOf(await b.get('k', EVENTUAL)), valueOf(await b.get('k', EVENTUAL))], `newer in ${newer}`).to.deep.eq([8, 8]);
    }
  });

  it('serves its own stale entry when the shared tier has none or does not answer, and not one the shared tier calls invalid', async () => {
    const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const { shared, a, b } = replicas();
    await b.set('k', { ...entryOf(7, ['any:t'], await b.versions(['any:t'])), swrMs: 600_000 });
    clock.tick(60_000);
    const get = sinon.stub(shared, 'get').rejects(new Error('down'));
    expect(valueOf(await b.get('k', EVENTUAL)), 'down').to.eq(7);
    get.resolves(undefined);
    expect(valueOf(await b.get('k', EVENTUAL)), 'no entry').to.eq(7);
    get.restore();
    await a.bump(['any:t']);
    expect(valueOf(await b.get('k', EVENTUAL)), 'invalid').to.eq(undefined);
  });

  // Fails when a copy is stamped with the upper tier's current versions while the shared tier missed a bump the upper tier took.
  it('does not trust an entry of the shared tier under a tag whose bump the shared tier refused, until a bump reaches it', async () => {
    const { shared, a, b } = replicas();
    await put(a, 'k', ['any:t'], 7);
    expect(valueOf(await b.get('k', EVENTUAL))).to.eq(7);
    const refused = sinon.stub(shared, 'bump').rejects(new Error('down'));
    await b.bump(['any:t']);
    refused.restore();
    // B sends the refused bump before its own next read of the shared tier, so A misses too.
    expect([valueOf(await b.get('k', EVENTUAL)), valueOf(await b.get('k', STRICT)), valueOf(await a.get('k', STRICT))]).to.deep.eq([undefined, undefined, undefined]);
    await b.bump(['any:t']);
    await put(a, 'k', ['any:t'], 8);
    expect(valueOf(await b.get('k', STRICT))).to.eq(8);
  });

  // Fails when a bump acknowledged late clears the distrust that a newer refused bump of its tag set.
  it('keeps distrusting a tag whose newer bump the shared tier refused while an older one was still unacknowledged', async () => {
    const { shared, a } = replicas();
    let ack = (): void => undefined;
    const bump = shared.bump.bind(shared);
    const slow = sinon.stub(shared, 'bump').callsFake(async (applied: readonly string[]) => bump(applied).then(() => new Promise<void>((resolve) => (ack = resolve))));
    const first = a.bump(['any:t']);
    await put(a, 'k', ['any:t'], 7);
    slow.rejects(new Error('down'));
    await a.bump(['any:t']);
    ack();
    await first;
    expect(valueOf(await a.get('k', STRICT))).to.eq(undefined);
  });

  // Fails when a bump acknowledged late clears a newer bump of its tag that the shared tier refused meanwhile: A
  // would read B's entry, which is valid there because the newer bump never reached the shared tier.
  it('does not read the shared tier while a newer bump of a tag is kept, though an older one was acknowledged late', async () => {
    const { shared, a, b } = replicas();
    let ack = (): void => undefined;
    const bump = shared.bump.bind(shared);
    const lower = sinon.stub(shared, 'bump').rejects(new Error('down'));
    await a.bump(['any:t']);
    lower.callsFake(async (applied: readonly string[]) => bump(applied).then(() => new Promise<void>((resolve) => (ack = resolve))));
    // Sent with the bump kept before it, and acknowledged late.
    const first = a.bump(['any:t']);
    lower.rejects(new Error('down'));
    await a.bump(['any:t']);
    ack();
    await first;
    await put(b, 'k', ['any:t'], 7);
    expect(valueOf(await a.get('k', STRICT))).to.eq(undefined);
  });

  // Fails when the tier forgets a bump it could not keep before maxTtl, or ignores the maxTtl it was given.
  it('past the cap of kept bumps does not use the shared tier until cache.maxTtl after the last bump it dropped', async () => {
    const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const shared = new MemoryCacheStore();
    const tier = new TieredCacheStore().useTiers(new MemoryCacheStore(), shared, { maxTtlMs: 600_000 });
    const refuse = sinon.stub(shared, 'bump').rejects(new Error('down'));
    await tier.bump(Array.from({ length: REFUSED_BUMPS_CAP + 1 }, (_, i) => `t${i}`));
    refuse.restore();
    clock.tick(599_999);
    shared.write('k', entryOf(7, ['any:t'], shared.versionsNow(['any:t'])));
    expect(valueOf(await tier.get('k', STRICT))).to.eq(undefined);
    clock.tick(1);
    expect(valueOf(await tier.get('k', STRICT))).to.eq(7);
  });

  // Fails when a tier is written under versions read at the write: it would hold the value as valid after the bump.
  it('leaves neither tier serving a value whose tag was bumped before or between its two writes', async () => {
    const { shared, a } = replicas();
    const before = await a.versions(['any:t']);
    await a.bump(['any:t']);
    await a.set('late', entryOf(7, ['any:t'], before));
    expect([valueOf(await a.get('late', EVENTUAL)), valueOf(await a.get('late', STRICT))]).to.deep.eq([undefined, undefined]);
    const versions = await a.versions(['any:t']);
    let open = (): void => undefined;
    const lowerWrite = new Promise<void>((resolve) => (open = resolve));
    const write = shared.set.bind(shared);
    sinon.stub(shared, 'set').callsFake(async (key: string, entry: CacheEntry) => lowerWrite.then(() => write(key, entry)));
    const setting = a.set('k', entryOf(7, ['any:t'], versions));
    await a.bump(['any:t']);
    open();
    await setting;
    expect([valueOf(await a.get('k', EVENTUAL)), valueOf(await a.get('k', STRICT))]).to.deep.eq([undefined, undefined]);
  });

  it('keeps an entry in the upper tier alone when the shared tier fails to store it, and drops it there on a bump', async () => {
    const { shared, a } = replicas();
    sinon.stub(shared, 'set').rejects(new Error('down'));
    await put(a, 'k', ['any:t'], 7);
    expect([shared.read('k'), valueOf(await a.get('k', EVENTUAL)), valueOf(await a.get('k', STRICT))]).to.deep.eq([undefined, 7, undefined]);
    await a.bump(['any:t']);
    expect(valueOf(await a.get('k', EVENTUAL))).to.eq(undefined);
  });

  it('serves its upper tier while the shared tier is down, stops calling it, and stores in the upper tier alone', async () => {
    const shared = new MemoryCacheStore();
    const tier = new TieredCacheStore().useTiers(new MemoryCacheStore(), shared, { breakerFailures: 2 });
    await put(tier, 'k', ['any:t'], 7);
    const down = sinon.stub(shared, 'get').rejects(new Error('down'));
    sinon.stub(shared, 'versions').rejects(new Error('down'));
    expect(valueOf(await tier.get('k', EVENTUAL))).to.eq(7);
    for (let i = 0; i < 3; i += 1) expect(valueOf(await tier.get('j', EVENTUAL))).to.eq(undefined);
    expect(down.callCount).to.eq(2);
    await put(tier, 'n', ['any:t'], 9);
    expect([valueOf(await tier.get('n', EVENTUAL)), shared.read('n')]).to.deep.eq([9, undefined]);
  });

  // Fails when strict falls back to the upper tier while the breaker is open, or when a bump is skipped by the breaker.
  it('while its breaker is open: strict misses, eventual serves the upper tier, bumps still reach the shared tier; one trial closes it', async () => {
    const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const shared = new MemoryCacheStore();
    const tier = new TieredCacheStore().useTiers(new MemoryCacheStore(), shared, { breakerFailures: 2, breakerResetMs: 1000 });
    await put(tier, 'k', ['any:t'], 7);
    const get = sinon.stub(shared, 'get').rejects(new Error('down'));
    for (let i = 0; i < 2; i += 1) await tier.get('j', EVENTUAL);
    get.restore();
    const lowerGet = sinon.spy(shared, 'get');
    const lowerBump = sinon.stub(shared, 'bump').rejects(new Error('down'));
    expect([valueOf(await tier.get('k', STRICT)), valueOf(await tier.get('k', EVENTUAL))]).to.deep.eq([undefined, 7]);
    await tier.bump(['any:other']);
    clock.tick(999);
    expect([valueOf(await tier.get('k', STRICT)), lowerGet.callCount, lowerBump.callCount]).to.deep.eq([undefined, 0, 1]);
    lowerBump.restore();
    clock.tick(1);
    expect([valueOf(await tier.get('k', STRICT)), valueOf(await tier.get('k', STRICT)), lowerGet.callCount]).to.deep.eq([7, 7, 2]);
  });

  it('writes both tiers, the upper one first, and deletes both', async () => {
    const { shared, aUpper, a } = replicas();
    const upperWrite = sinon.spy(aUpper, 'write');
    const lowerSet = sinon.spy(shared, 'set');
    await put(a, 'k', [], 3);
    expect([valueOf(shared.read('k')), upperWrite.calledBefore(lowerSet), lowerSet.callCount]).to.deep.eq([3, true, 1]);
    await a.delete('k');
    expect([shared.read('k'), valueOf(await a.get('k', EVENTUAL))]).to.deep.eq([undefined, undefined]);
  });

  it('is opened from cache.caches.<name> and refuses a tier it cannot use', async () => {
    const tiered = { store: 'TieredCacheStore' };
    const caches = { shared: { ...tiered, lower: 'MemoryCacheStore', consistency: 'strict' }, nolower: tiered, badupper: { ...tiered, upper: 'TieredCacheStore', lower: 'MemoryCacheStore' }, badlower: { ...tiered, lower: 'TieredCacheStore' } };
    const app = await createTestApp({ config: { cache: { ttlJitter: 0, caches } } });
    try {
      expect(await cache('shared').wrap('k', { ttl: '1m' }, async () => 5)).to.eq(5);
      expect(await cache('shared').get('k')).to.eq(5);
      for (const name of ['nolower', 'badupper', 'badlower']) expect(await rejection(cache(name).get('k'))).to.be.instanceOf(CacheConfigError);
    } finally {
      await app.dispose();
    }
  });

  // Fails when a numeric key accepts 0 (or null, which the schema coerces to 0) or a name accepts ''.
  it('refuses at boot a breaker or tier setting it could not run with, and names the key', async () => {
    const wrong: [Record<string, unknown>, string][] = [
      [{ breaker: { failures: 0 } }, 'breaker.failures'],
      [{ breaker: { failures: null } }, 'breaker.failures'],
      [{ breaker: { resetAfter: 0 } }, 'breaker.resetAfter'],
      [{ breaker: { resetAfter: '0s' } }, 'breaker.resetAfter'],
      [{ caches: { s: { store: 'TieredCacheStore', lower: '' } } }, 'caches.s.lower'],
    ];
    for (const [section, key] of wrong) expect(String(await rejection(createTestApp({ config: { cache: section } })))).to.contain(key);
  });

  // Fails without the replay: b, which never saw the bump, reads the shared entry as valid.
  it('reads its shared tier only after the bumps that tier refused were sent', async () => {
    const { shared, a, b } = replicas();
    await put(b, 'k', ['any:t'], 7);
    const refuse = sinon.stub(shared, 'bump').rejects(new Error('down'));
    await a.bump(['any:t']);
    expect(valueOf(await a.get('k', STRICT))).to.eq(undefined);
    refuse.restore();
    expect(valueOf(await a.get('k', STRICT))).to.eq(undefined);
    expect(valueOf(await b.get('k', STRICT))).to.eq(undefined);
  });
});

describe('TieredCacheStore between two processes', () => {
  let started: TestApp[] = [];

  beforeEach(() => {
    wire.reset();
    SharedTier.reset();
    started = [];
  });

  afterEach(async () => {
    sinon.restore();
    for (const app of started) await app.dispose();
  });

  // Fails when eventual outlives the entry it copied (a restamped copy), and when strict answers from the upper tier.
  it('with a lost bus message: eventual serves the old value until the entry ends, strict misses at once', async () => {
    const caches = { eventual: TIERED, strict: { ...TIERED, consistency: 'strict' } };
    started = [await startProcess(caches), await startProcess(caches)];
    const [a, b] = started.map((app) => app.container);
    const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    for (const name of ['eventual', 'strict']) await cache(name, a).set('k', 'old', TAGGED);
    clock.tick(30_000);
    for (const name of ['eventual', 'strict']) expect(await cache(name, b).get('k')).to.eq('old');
    wire.dropping = true;
    await cache('eventual', a).invalidate(['any:t']);
    expect([await cache('strict', b).get('k'), await cache('eventual', b).get('k')]).to.deep.eq([undefined, 'old']);
    expect(await cache('eventual', b).get('k', { consistency: 'strict' }), 'strict for one call').to.eq(undefined);
    clock.tick(29_999);
    expect(await cache('eventual', b).get('k')).to.eq('old');
    clock.tick(1);
    expect(await cache('eventual', b).get('k')).to.eq(undefined);
  });

  it('does not compute a stale value again when another process has already stored a fresh one', async () => {
    started = [await startProcess({ eventual: TIERED }), await startProcess({ eventual: TIERED })];
    const [a, b] = started.map((app) => app.container);
    const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const options = { ...TAGGED, swr: '10m' };
    await cache('eventual', a).set('k', 'old', options);
    expect(await cache('eventual', b).get('k')).to.eq('old');
    clock.tick(60_000);
    await cache('eventual', a).set('k', 'new', options);
    const compute = sinon.fake.resolves('again');
    expect([await cache('eventual', b).wrap('k', options, compute), await cache('eventual', b).get('k'), compute.callCount]).to.deep.eq(['new', 'new', 0]);
  });

  // Fails without the second upper bump: a read while the shared tier takes the bump copies the old entry up under the new versions.
  it('never serves the invalidating process a value stored before its invalidate() resolved, its echo held or lost', async () => {
    started = [await startProcess({ eventual: TIERED, strict: { ...TIERED, consistency: 'strict' } })];
    const a = started[0].container;
    for (const lose of [() => wire.hold(), () => (wire.dropping = true)]) {
      for (const name of ['eventual', 'strict']) await cache(name, a).set('k', 'old', TAGGED);
      let open = (): void => undefined;
      SharedTier.gate = new Promise((resolve) => (open = resolve));
      lose();
      const invalidating = cache('eventual', a).invalidate(['any:t']);
      await drain();
      expect(await cache('eventual', a).get('k')).to.eq('old');
      open();
      await invalidating;
      expect([await cache('eventual', a).get('k'), await cache('strict', a).get('k')]).to.deep.eq([undefined, undefined]);
    }
  });

  // Fails when the shared tier keys an entry without the scope part of the key the cache built.
  it('never lets two tenants share an entry through either tier', async () => {
    for (const id of ['t1', 't2']) started.push(await startProcess({ shared: TIERED }, (c) => c.register(tenant(id)).as(CacheScope)));
    const [one, two] = started.map((app) => app.container);
    expect([await cache('shared', one).wrap('k', TAGGED, async () => 'one'), await cache('shared', two).get('k')]).to.deep.eq(['one', undefined]);
  });

  // Fails when a read hands out a view of the entry: the upper tier of the reader and the shared tier hold the same bytes here.
  it('keeps the bytes of both tiers when a reader changes the Buffer it got', async () => {
    const caches = { eventual: TIERED, strict: { ...TIERED, consistency: 'strict' } };
    started = [await startProcess(caches), await startProcess(caches)];
    const [a, b] = started.map((app) => app.container);
    for (const name of ['eventual', 'strict']) {
      await cache(name, a).set('k', Buffer.from('secret'), TAGGED);
      // For b the first read comes from the shared tier, the next ones from its upper tier when eventual.
      for (const reader of [b, b, a, b]) {
        const value = await cache(name, reader).get<Buffer>('k');
        expect(value).to.deep.eq(Buffer.from('secret'));
        value?.fill('*');
      }
    }
  });

  it('clearLocal drops the upper tier only; the shared tier still answers', async () => {
    const { shared, bUpper, b } = replicas();
    await put(b, 'k', ['any:t'], 7);
    await b.clearLocal();
    expect(bUpper.read('k')).to.eq(undefined);
    expect(valueOf(shared.read('k'))).to.eq(7);
    expect(valueOf(await b.get('k', EVENTUAL))).to.eq(7);
  });
});
