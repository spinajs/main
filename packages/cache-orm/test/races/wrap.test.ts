import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DEFAULT_CACHE, cache } from '@spinajs/cache';
import type { Cache, CacheOptions } from '@spinajs/cache';
import type { TestApp } from '@spinajs/testing';
import { bootCacheApp, mainDriver, seed } from '../support/app.js';
import { Invoice } from '../support/models.js';
import { held, holdNextSelect, nextStore } from './hand-over.js';
import { StoreTimeWrapCache, mutateCaches } from './mutants.js';

const MINUTE = 60_000;

/** P3, miss: a computation begins, its tag is bumped, the computation stores; what does a caller after both get? */
async function afterOverlappedMiss(subject: Cache, key: string): Promise<string> {
  const options: CacheOptions = { ttl: '10m', tags: [`any:${key}`] };
  const computation = held<string>();
  const first = subject.wrap(key, options, computation.compute);
  await computation.started;
  await subject.invalidate([`any:${key}`]);
  computation.release('before the write');
  await first;
  return subject.wrap(key, options, async () => 'after the write');
}

/** P3, refresh: the refresh of a stale entry begins, its tag is bumped, the refresh stores; what does a caller after both get? */
async function afterOverlappedRefresh(subject: Cache, clock: sinon.SinonFakeTimers, key: string): Promise<string> {
  const options: CacheOptions = { ttl: '1m', swr: '10m', tags: [`any:${key}`] };
  await subject.wrap(key, options, async () => 'first');
  clock.tick(MINUTE + 1);
  const refresh = held<string>();
  const stored = nextStore();
  await subject.wrap(key, options, refresh.compute);
  await refresh.started;
  await subject.invalidate([`any:${key}`]);
  refresh.release('before the write');
  await stored;
  return subject.wrap(key, options, async () => 'after the write');
}

const statuses = (rows: readonly Invoice[]): string[] => rows.map((row) => row.Status);

/** P3 through `.cache({ swr })`: its refresh runs the statement on the driver, held there across a write. */
async function afterOverlappedOrmRefresh(clock: sinon.SinonFakeTimers): Promise<{ served: string[]; fresh: string[] }> {
  const read = async (): Promise<string[]> => statuses(await Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: '1m', swr: '10m' }));
  await read();
  clock.tick(MINUTE + 1);
  const refresh = holdNextSelect(mainDriver());
  await read();
  await refresh.reached;
  await Invoice.update({ Status: 'void' }).where('Id', 1);
  const stored = nextStore();
  refresh.letGo();
  await stored;
  return { served: await read(), fresh: statuses(await Invoice.where('customer_id', 1).orderBy('Id')) };
}

describe('wrap() never hands a caller after a write a value computed before it, on every way to the store', function () {
  this.timeout(30_000);

  let app: TestApp;
  let clock: sinon.SinonFakeTimers;

  const product = (): Cache => cache(DEFAULT_CACHE, app.container);

  before(async () => {
    app = await bootCacheApp();
  });

  after(async () => {
    await app.dispose();
  });

  beforeEach(async () => {
    const driver = mainDriver();
    await driver.truncate('invoice');
    await driver.truncate('customer');
    await seed();
    clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
  });

  afterEach(() => {
    sinon.restore();
  });

  // P3's store half. Fails for a wrap that reads the tag versions when it stores (M2's shape, BET8-A-F1's sibling).
  it('P3 (wrap): a computation an invalidation overlapped stores an entry that is already invalid', async () => {
    expect(await afterOverlappedMiss(product(), 'overlapped-miss')).to.eq('after the write');
  });

  it('P3 (wrap) on M2w: fails for a wrap that reads the versions when it stores', async () => {
    expect(await afterOverlappedMiss(new StoreTimeWrapCache(product()), 'overlapped-miss-mutant')).to.eq('before the write');
  });

  it('P3 (refresh): a refresh an invalidation overlapped stores an entry that is already invalid', async () => {
    expect(await afterOverlappedRefresh(product(), clock, 'overlapped-refresh')).to.eq('after the write');
  });

  it('P3 (refresh) on M2w: fails for a refresh that reads the versions when it stores', async () => {
    expect(await afterOverlappedRefresh(new StoreTimeWrapCache(product()), clock, 'overlapped-refresh-mutant')).to.eq('before the write');
  });

  it('P3 (.cache() refresh): a refresh a write overlapped leaves no old rows cached', async () => {
    const outcome = await afterOverlappedOrmRefresh(clock);

    expect(outcome.served).to.deep.equal(outcome.fresh);
  });

  it('P3 (.cache() refresh) on M2w: fails for a refresh that reads the versions when it stores', async () => {
    mutateCaches((named) => new StoreTimeWrapCache(named));

    const outcome = await afterOverlappedOrmRefresh(clock);

    expect(outcome.served).to.not.deep.equal(outcome.fresh);
  });
});
