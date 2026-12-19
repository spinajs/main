import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { CacheService, DEFAULT_CACHE, cache } from '@spinajs/cache';
import type { Cache, CacheOptions } from '@spinajs/cache';
import type { TestApp } from '@spinajs/testing';
import { bootCacheApp } from '../support/app.js';
import { held, nextStore } from './hand-over.js';
import { FillAtFillTimeCache, StoreTimeWrapCache, UncappedSwrFillCache } from './mutants.js';

const MINUTE = 60_000;
const OPTIONS: CacheOptions = { ttl: '30m', swr: '30m', tags: ['any:lifetime'] };

/** One way an entry reaches the store; `meanwhile` runs after the tag versions were read and before the store. */
type Way = (subject: Cache, key: string, clock: sinon.SinonFakeTimers, meanwhile: () => void) => Promise<void>;

const WAYS: Readonly<Record<'fill' | 'wrap' | 'refresh', Way>> = {
  fill: async (subject, key, _clock, meanwhile) => {
    const miss = await subject.lookup<number>(key, OPTIONS);
    if (miss.hit) throw new Error(`${key} was cached before the test`);
    meanwhile();
    await miss.fill(1);
  },
  wrap: async (subject, key, _clock, meanwhile) => {
    const computation = held<number>();
    const wrapped = subject.wrap(key, OPTIONS, computation.compute);
    await computation.started;
    meanwhile();
    computation.release(1);
    await wrapped;
  },
  // The stale-while-revalidate refresh of wrap(), the path of .cache({ swr }) too (plan C P11).
  refresh: async (subject, key, clock, meanwhile) => {
    await subject.wrap(key, OPTIONS, async () => 0);
    clock.tick(31 * MINUTE);
    const refresh = held<number>();
    const stored = nextStore();
    await subject.wrap(key, OPTIONS, refresh.compute);
    await refresh.started;
    meanwhile();
    refresh.release(1);
    await stored;
  },
};

/** Stored 50 minutes after its reading, then looked up at once and 11 minutes later (cache.maxTtl is one hour); a stale hit counts as a hit. */
async function lateStore(way: Way, subject: Cache, clock: sinon.SinonFakeTimers, key: string): Promise<{ afterStore: boolean; pastCap: boolean }> {
  await way(subject, key, clock, () => clock.tick(50 * MINUTE));
  const afterStore = (await subject.lookup<number>(key, OPTIONS)).hit;
  clock.tick(11 * MINUTE);
  return { afterStore, pastCap: (await subject.lookup<number>(key, OPTIONS)).hit };
}

/** Stored 61 minutes after its reading: nothing may be written. */
async function storedTooLate(way: Way, subject: Cache, clock: sinon.SinonFakeTimers, key: string): Promise<boolean> {
  await way(subject, key, clock, () => clock.tick(61 * MINUTE));
  return (await subject.lookup<number>(key, OPTIONS)).hit;
}

describe('an entry ends cache.maxTtl after its versions were read, on every way to the store', function () {
  this.timeout(30_000);

  let app: TestApp;
  let clock: sinon.SinonFakeTimers;
  let maxTtlMs: number;

  const product = (): Cache => cache(DEFAULT_CACHE, app.container);
  const MUTANTS: Readonly<Record<'fill' | 'wrap' | 'refresh', [string, () => Cache]>> = {
    fill: ['M2', () => new FillAtFillTimeCache(product())],
    wrap: ['M2w', () => new StoreTimeWrapCache(product())],
    refresh: ['M2w', () => new StoreTimeWrapCache(product())],
  };

  before(async () => {
    app = await bootCacheApp();
    maxTtlMs = (await app.resolve(CacheService)).config.maxTtlMs;
  });

  after(async () => {
    await app.dispose();
  });

  beforeEach(() => {
    clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
  });

  // Also restores the fake Date and the stub of nextStore().
  afterEach(() => {
    sinon.restore();
  });

  for (const way of ['fill', 'wrap', 'refresh'] as const) {
    const [mutant, mutated] = MUTANTS[way];

    // P4, BET8-A-F2's lifetime half. Fails for a way to the store that starts the entry's lifetime, or its swr, when it stores.
    it(`P4 (${way}): ends an entry stored 50 minutes after its reading at the cap that the reading started`, async () => {
      expect(await lateStore(WAYS[way], product(), clock, `late-${way}`)).to.deep.eq({ afterStore: true, pastCap: false });
    });

    it(`P4 (${way}) on ${mutant}: fails for a way to the store that starts the lifetime itself`, async () => {
      expect((await lateStore(WAYS[way], mutated(), clock, `late-${way}-mutant`)).pastCap).to.eq(true);
    });
  }

  for (const way of ['fill', 'wrap'] as const) {
    const [mutant, mutated] = MUTANTS[way];

    it(`P4 (${way}): writes nothing for a reading older than cache.maxTtl`, async () => {
      expect(await storedTooLate(WAYS[way], product(), clock, `too-late-${way}`)).to.eq(false);
    });

    it(`P4 (${way}) on ${mutant}: fails for a way to the store that writes after the cap`, async () => {
      expect(await storedTooLate(WAYS[way], mutated(), clock, `too-late-${way}-mutant`)).to.eq(true);
    });
  }

  it('P4 (fill) on M4s: fails for a fill that cuts ttl to the cap and leaves swr whole', async () => {
    expect((await lateStore(WAYS.fill, new UncappedSwrFillCache(product(), maxTtlMs), clock, 'late-swr-mutant')).pastCap).to.eq(true);
  });
});
