import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { CacheService, TagBus } from '@spinajs/cache';
import type { TestApp } from '@spinajs/testing';
import { bootCacheApp } from '../support/app.js';
import { FAULT_READS, FAULT_TTL_MS, FAULT_WRITES, FaultWorld, FaultyDbTagBus, FaultyInProcessTagBus, SeedRun, faultSeeds, resetFaultData } from './world.js';

for (const transport of ['db', 'pubsub'] as const) {
  describe(`an outage of the shared cache tier, ${transport === 'db' ? 'DbTagBus' : 'pub/sub'}`, function () {
    this.timeout(0);

    let app: TestApp;
    let service: CacheService;
    let clock: sinon.SinonFakeTimers;
    let world: FaultWorld | undefined;

    const open = (seed: number): FaultWorld => {
      world = new FaultWorld(service, { transport, tiering: 'tiered', seed, rules: [] });
      return world;
    };

    before(async () => {
      app = await bootCacheApp({
        cache: { bus: transport === 'db' ? 'FaultyDbTagBus' : 'FaultyInProcessTagBus', orm: { tagLog: { pollMs: 3_600_000 } } },
        register: (container) => {
          container.register(FaultyDbTagBus).as(TagBus);
          container.register(FaultyInProcessTagBus).as(TagBus);
        },
      });
      service = await app.resolve(CacheService);
    });

    after(async () => {
      await app.dispose();
    });

    beforeEach(async () => {
      await resetFaultData();
      clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    });

    afterEach(() => {
      world?.dispose();
      world = undefined;
      clock.restore();
    });

    it('answers from the database while the shared tier is down, and fails no write', async () => {
      const current = open(1);
      const list = FAULT_READS[0];
      await current.poll('B');
      await current.replica('B').read(list.build);
      current.lower.down = true;

      await current.write('A', () => FAULT_WRITES[0](current.random));
      await current.poll('B');

      const fresh = await current.fresh(list.build);
      expect(await current.replica('B').read(list.build)).to.deep.equal(fresh);
      expect(await current.replica('C').read(list.build)).to.deep.equal(fresh);
    });

    /** B stores an entry in the shared tier, which then misses the bump of A's write; B hears the write. */
    const outageMissesWrite = async (current: FaultWorld): Promise<unknown[]> => {
      const list = FAULT_READS[0];
      await current.poll('B');
      await current.replica('B').read(list.build);
      current.lower.down = true;
      await current.write('A', () => FAULT_WRITES[0](current.random));
      await current.poll('B');
      current.lower.down = false;
      return current.fresh(list.build);
    };

    // BET8-A-Q1 = B (plan A K22). Fails when a refused bump is not kept: B reads its own old entry back from the tier.
    it('serves a replica that stayed up through the outage fresh: the bump the tier refused is sent before B reads it', async () => {
      const current = open(2);
      const fresh = await outageMissesWrite(current);

      expect(await current.replica('B').read(FAULT_READS[0].build)).to.deep.equal(fresh);
    });

    // Bounded, not closed: D kept nothing, and the replay is lazy (plan A's second read, RB8A-3).
    it('leaves a replica started after the outage stale for at most the TTL, and fresh once a replica that kept the bump used the tier', async () => {
      const current = open(3);
      const fresh = await outageMissesWrite(current);
      const list = FAULT_READS[0];

      await current.replica('D').read(list.build); // may answer the old rows, and keeps them in its memory tier
      await current.replica('B').read(list.build); // B sends the bump it kept before it reads the tier
      expect(await current.replica('E').read(list.build)).to.deep.equal(fresh);
      clock.tick(FAULT_TTL_MS + 1);
      expect(await current.replica('D').read(list.build)).to.deep.equal(fresh);
    });

    it(`keeps every replica within the TTL over ${faultSeeds().length} seeds with outages`, async () => {
      let reads = 0;
      for (const seed of faultSeeds()) {
        await resetFaultData();
        const current = open(seed);
        const run = new SeedRun(current, FAULT_READS, FAULT_WRITES);
        await run.run(30, true);
        await run.quiesce(() => clock.tick(FAULT_TTL_MS + 1));
        reads += run.reads;
        current.dispose();
        world = undefined;
      }

      expect(reads).to.be.above(0);
    });
  });
}
