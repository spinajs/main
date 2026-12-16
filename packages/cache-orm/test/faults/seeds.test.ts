import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { CacheService, TagBus } from '@spinajs/cache';
import type { TestApp } from '@spinajs/testing';
import { bootCacheApp } from '../support/app.js';
import { LateLossBus, SwallowsFailedBumps, ZeroOnLossStore } from './mutants.js';
import { FAULT_READS, FAULT_TTL_MS, FAULT_WRITES, FaultWorld, FaultyDbTagBus, SeedRun, resetFaultData } from './world.js';
import type { FaultWorldOptions, Transport } from './world.js';

/** Fixed, not CACHE_FAULT_SEEDS: a mutant must fail on every run. 30 seeds: M7 dies in about 1 seed of 15 (5 and 14 at 5c6fa5cf02). */
const MUTANT_SEEDS = Array.from({ length: 30 }, (_, index) => index + 1);

/** The seeded runs of store-outage.test.ts (tiered, outages, losses, expiries) on a mutant; the first error, if any. */
async function firstFailure(service: CacheService, transport: Transport, mutation: () => Pick<FaultWorldOptions, 'lower' | 'client'>): Promise<unknown> {
  for (const seed of MUTANT_SEEDS) {
    // A clock per seed: an expiry must not carry into the next seed, where LateLossBus would drop every message from its first step.
    const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const expire = (): void => {
      clock.tick(FAULT_TTL_MS + 1);
    };
    let world: FaultWorld | undefined;
    try {
      await resetFaultData();
      world = new FaultWorld(service, { transport, tiering: 'tiered', seed, rules: [], ...mutation() });
      const run = new SeedRun(world, FAULT_READS, FAULT_WRITES);
      await run.run(30, true, expire);
      await run.quiesce(expire);
    } catch (error) {
      return error;
    } finally {
      world?.dispose();
      clock.restore();
    }
  }
  return undefined;
}

describe('seeded runs fail on what no fault excuses', function () {
  this.timeout(0);

  describe('DbTagBus', () => {
    let app: TestApp;
    let service: CacheService;

    before(async () => {
      app = await bootCacheApp({ cache: { bus: 'FaultyDbTagBus', orm: { tagLog: { pollMs: 3_600_000 } } }, register: (container) => container.register(FaultyDbTagBus).as(TagBus) });
      service = await app.resolve(CacheService);
    });

    after(async () => {
      await app.dispose();
    });

    // P10. Passes on the mutant while every read after an outage is excused, as in cq-06b.
    it('P10 on M10b: a client of the shared tier that swallows a refused bump', async () => {
      const failure = await firstFailure(service, 'db', () => ({ client: (lower) => new SwallowsFailedBumps(lower) }));

      expect(String(failure)).to.include('no fault excuses it');
    });

    // P7 in seeds: the action 'lose'.
    it('P7 on M7: a shared tier that reads a lost version as 0', async () => {
      const failure = await firstFailure(service, 'db', () => ({ lower: new ZeroOnLossStore() }));

      expect(String(failure)).to.include('no fault excuses it');
    });
  });

  describe('pub/sub', () => {
    let app: TestApp;
    let service: CacheService;

    before(async () => {
      app = await bootCacheApp({ cache: { bus: 'LateLossBus' }, register: (container) => container.register(LateLossBus).as(TagBus) });
      service = await app.resolve(CacheService);
    });

    after(async () => {
      await app.dispose();
    });

    // P10. Passes on the mutant while the seed's clock never moves.
    it('P10 on M10: a bus that loses messages no fault rule records', async () => {
      const failure = await firstFailure(service, 'pubsub', () => ({}));

      expect(String(failure)).to.include('no fault excuses it');
    });
  });
});
