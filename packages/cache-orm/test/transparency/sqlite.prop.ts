import 'mocha';
import '@spinajs/orm-sqlite';
import { expect } from 'chai';
import sinon from 'sinon';
import { CacheService } from '@spinajs/cache';
import { cacheTransparency } from '@spinajs/testing-orm/cache-transparency';
import type { TransparencyStep } from '@spinajs/testing-orm/cache-transparency';
import { EarlyAckStore, FillAtFillTimeCache, KeyOnlyFlightCache, applyLater, firstPartitionOnly, mutateCaches } from '../races/mutants.js';
import { KILLS } from './kills.js';
import { cacheOrmSubject, TRANSPARENCY_CACHE, TRANSPARENCY_CACHE_CAPTURE, violationMessage } from './subject.js';

const outcomeOf = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('cache transparency on sqlite', function () {
  this.timeout(0);

  afterEach(() => sinon.restore());

  for (const store of ['memory', 'tiered'] as const) {
    it(`sqlite ${store}: a cached read answers what an uncached read answers`, async () => {
      const report = await cacheTransparency({ subject: cacheOrmSubject(), dialect: 'sqlite', store, cache: TRANSPARENCY_CACHE });

      expect(report.reads).to.be.at.least(report.runs);
      expect(report.hits).to.be.above(0);
      expect(report.refusals).to.be.above(0);
      expect(report.overlaps).to.be.above(0);
    });
  }

  it('sqlite memory capture: bulk writes bump only the rows the write capture read', async () => {
    const report = await cacheTransparency({ subject: cacheOrmSubject(), dialect: 'sqlite', store: 'memory', cache: TRANSPARENCY_CACHE_CAPTURE });

    expect(report.hits).to.be.above(0);
  });

  it('fails a cache whose invalidations never reach its store', async () => {
    sinon.stub(CacheService.prototype, 'apply').resolves();

    const outcome: unknown = await cacheTransparency({ subject: cacheOrmSubject(), dialect: 'sqlite', store: 'memory', cache: TRANSPARENCY_CACHE, runs: 100, seed: 1, shrink: false }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(violationMessage(outcome), String(outcome)).to.include('with the cache and');
  });

  it('sqlite slow: a cached read right after a write answers what an uncached read answers, with bumps that land late', async () => {
    const report = await cacheTransparency({ subject: cacheOrmSubject(), dialect: 'sqlite', store: 'slow', cache: TRANSPARENCY_CACHE, examples: Object.values(KILLS) });

    expect(report.reads).to.be.at.least(report.runs);
    expect(report.hits).to.be.above(0);
    // The kill examples hold three reads; more means a generated overlap was held too.
    expect(report.overlaps).to.be.above(3);
  });

  describe('mutants the suite must fail', () => {
    /** The kill on the product, where it must hold, then on the mutant, where it must break: the same example and 20 sequences. */
    const killed = async (kill: readonly TransparencyStep[], mutate: () => void, mutated: Readonly<Record<string, unknown>> = TRANSPARENCY_CACHE): Promise<unknown> => {
      const run = (cache: Readonly<Record<string, unknown>>): Promise<unknown> =>
        outcomeOf(cacheTransparency({ subject: cacheOrmSubject(), dialect: 'sqlite', store: 'memory', cache, runs: 20, seed: 1, shrink: false, examples: [kill] }));
      expect(await run(TRANSPARENCY_CACHE), 'the kill sequence on the product').to.eq(undefined);
      // The product's subject spied Perf.count; the mutant's subject spies it again.
      sinon.restore();
      mutate();
      return run(mutated);
    };

    // P1. The bumps are held until the cached read after the write has looked up.
    it('M1: a write that returns before its own invalidation reached the cache', async () => {
      const outcome = await killed(KILLS.late, () => applyLater('lookup'));

      expect(violationMessage(outcome), String(outcome)).to.include('with the cache and');
    });

    // P1, the runner's order. Passes on the mutant while the runner reads the database before the cache after a write.
    it('M1s: an invalidation that lands during the next statement', async () => {
      const outcome = await killed(KILLS.lateBulk, () => applyLater('statement'));

      expect(violationMessage(outcome), String(outcome)).to.include('with the cache and');
    });

    // P1 after a commit. Passes on the mutant while the runner reads the keys between a commit and the next cached read.
    it('M1s after a commit: an invalidation that lands during the first statement after the commit', async () => {
      const outcome = await killed(KILLS.lateCommit, () => applyLater('statement'));

      // Case 1 is the kill sequence; a generated case of the 20 kills this mutant through a plain write too.
      expect(violationMessage(outcome), String(outcome)).to.include('case 1, ').and.include('with the cache and');
    });

    // P1. The correct store of the same shape is 'slow', which the run 'sqlite slow:' passes.
    it('M1b: a store that acknowledges a bump before it applied it', async () => {
      const outcome = await killed(KILLS.late, () => undefined, { ...TRANSPARENCY_CACHE, caches: { default: { store: EarlyAckStore.name } } });

      expect(violationMessage(outcome), String(outcome)).to.include('with the cache and');
    });

    // P5. Both clients are read, so it fails whichever row's partition the mutant keeps.
    it('M5: a write over two partitions that invalidates one', async () => {
      const outcome = await killed(KILLS.partition, firstPartitionOnly);

      expect(violationMessage(outcome), String(outcome)).to.include('with the cache and');
    });

    // P2. Passes on the mutant while no read is held across a write.
    it('M2: a fill that reads the tag versions when it stores', async () => {
      const outcome = await killed(KILLS.fill, () => mutateCaches((cache) => new FillAtFillTimeCache(cache)));

      expect(violationMessage(outcome), String(outcome)).to.include('with the cache and').and.include('orders-of-client');
    });

    // P2 for a populate child. Passes on the mutant while only a read's first select is ever held.
    it('M2 in a populate child: a child fill that reads the tag versions when it stores', async () => {
      const outcome = await killed(KILLS.fillChild, () => mutateCaches((cache) => new FillAtFillTimeCache(cache)));

      expect(violationMessage(outcome), String(outcome)).to.include('with the cache and').and.include('client-with-orders');
    });

    // P3. Passes on the mutant while no read goes through wrap(), or the second caller starts only after the first ended.
    it('M3: single flight by key alone', async () => {
      const outcome = await killed(KILLS.flight, () => mutateCaches((cache) => new KeyOnlyFlightCache(cache)));

      expect(violationMessage(outcome), String(outcome)).to.include('with the cache and').and.include('orders-wrapped');
    });
  });
});
