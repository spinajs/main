import 'mocha';
import { isDeepStrictEqual } from 'node:util';
import { expect } from 'chai';
import sinon from 'sinon';
import { CacheService, CacheStore, MemoryCacheStore, TagBus } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import type { TestApp } from '@spinajs/testing';
import { applyLater } from '../races/mutants.js';
import { bootCacheApp, mainDriver } from '../support/app.js';
import { Customer, Invoice } from '../support/models.js';
import { applyToAskedCachesOnly } from './mutants.js';
import { FAULT_TTL_MS, FaultyDbTagBus, FaultyInProcessTagBus, resetFaultData } from './world.js';

/** A shared tier whose bump lands a macrotask late; the product awaits it. versions.test.ts P8 is the test of a tier bump left unawaited. */
@NewInstance()
@Injectable(CacheStore)
class LateBumpStore extends MemoryCacheStore {
  public override async bump(bumps: readonly TagBump[]): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await super.bump(bumps);
  }
}

const BUS = { db: 'FaultyDbTagBus', pubsub: 'FaultyInProcessTagBus' } as const;

const statuses = (rows: readonly Invoice[]): string[] => rows.map((row) => row.Status);

/** P8: whether the writer's cached read right after its own write answers what the database holds, outside a transaction and inside one. */
async function ownWrites(): Promise<boolean[]> {
  const cached = async (): Promise<string[]> => statuses(await Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: FAULT_TTL_MS }));
  const uncached = async (): Promise<string[]> => statuses(await Invoice.where('customer_id', 1).orderBy('Id'));
  const answers: boolean[] = [];
  for (const [status, inTransaction] of [
    ['void', false],
    ['paid', true],
  ] as const) {
    await cached();
    const write = async (): Promise<void> => {
      await Invoice.update({ Status: status }).where('Id', 1);
    };
    await (inTransaction ? mainDriver().transaction(write) : write());
    const served = await cached();
    answers.push(isDeepStrictEqual(served, await uncached()));
  }
  return answers;
}

/** P6, the service half: how many stores one write bumps, after a read of the default cache only (`other` is never read). */
async function storesBumped(): Promise<number> {
  await Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: FAULT_TTL_MS });
  const bump = sinon.spy(MemoryCacheStore.prototype, 'bump');
  await Invoice.update({ Status: 'void' }).where('Id', 1);
  return new Set(bump.thisValues).size;
}

for (const transport of ['db', 'pubsub'] as const) {
  describe(`the writer's own cache, ${transport === 'db' ? 'DbTagBus' : 'pub/sub'}`, function () {
    this.timeout(30_000);

    let app: TestApp;

    before(async () => {
      app = await bootCacheApp({
        cache: {
          bus: BUS[transport],
          orm: { tagLog: { pollMs: 3_600_000 } },
          caches: { default: { store: 'TieredCacheStore', upper: 'MemoryCacheStore', lower: LateBumpStore.name }, other: { store: 'MemoryCacheStore' } },
        },
        register: (container) => {
          container.register(FaultyDbTagBus).as(TagBus);
          container.register(FaultyInProcessTagBus).as(TagBus);
        },
      });
    });

    after(async () => {
      await app.dispose();
    });

    beforeEach(async () => {
      await resetFaultData();
    });

    afterEach(() => {
      sinon.restore();
    });

    // BET8-C-F5, plan C P15. Fails when a write returns before its bumps reached this process's own cache.
    it('answers the writer what the database holds right after its own write', async () => {
      expect(await ownWrites()).to.deep.equal([true, true]);
    });

    it('P8 on M1: fails when apply() hands the bumps on after the write returned', async () => {
      applyLater('lookup');

      expect(await ownWrites()).to.not.deep.equal([true, true]);
    });

    // CA-03-R1's service half (second read, P6 (c)). Fails for an apply() that bumps only the caches someone asked for.
    it('P6: bumps the store of a configured cache this process never read through', async () => {
      expect(await storesBumped()).to.eq(2);
    });

    it('P6 on M6s: fails for an apply() that bumps only the caches a caller asked for', async () => {
      applyToAskedCachesOnly();

      expect(await storesBumped()).to.eq(1);
    });
  });
}

// Its own app. The boot's migrations write, and that write's WriteTagPublisher resolves the service; the test drops that
// instance, so the write under test is the first to need one.
describe('a process that only writes', function () {
  this.timeout(30_000);

  let app: TestApp;

  before(async () => {
    app = await bootCacheApp({ cache: { orm: { tagLog: { pollMs: 3_600_000 } }, caches: { default: { store: 'MemoryCacheStore' }, other: { store: 'MemoryCacheStore' } } } });
  });

  after(async () => {
    await app.dispose();
  });

  afterEach(() => {
    sinon.restore();
  });

  // P6, RCQ62-F5. Fails for a write path that finds the service with DI.get, which has nothing until someone resolved it.
  it('P6: a process that only writes bumps the store of every configured cache on its first write', async () => {
    await DI.get(CacheService)?.dispose();
    DI.uncache(CacheService);
    expect(app.container.isResolved(CacheService), 'something resolved the CacheService before the first write').to.eq(false);
    const bump = sinon.spy(MemoryCacheStore.prototype, 'bump');

    await Customer.insert({ Id: 1, Name: 'ann' });

    expect(new Set(bump.thisValues).size).to.eq(2);
  });
});
