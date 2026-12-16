import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { CacheService, TagBus } from '@spinajs/cache';
import type { FaultRule } from '@spinajs/simulation';
import type { TestApp } from '@spinajs/testing';
import { bootCacheApp } from '../support/app.js';
import { IgnoresTtlCache } from './mutants.js';
import { FAULT_READS, FAULT_TTL_MS, FAULT_WRITES, FaultWorld, FaultyDbTagBus, FaultyInProcessTagBus, SeedRun, faultSeeds, resetFaultData, tagLogRows } from './world.js';
import type { FaultWorldOptions, Tiering, Transport } from './world.js';

const BUS: Readonly<Record<Transport, string>> = { db: 'FaultyDbTagBus', pubsub: 'FaultyInProcessTagBus' };
const POINT = { db: 'test.cache.deliver', pubsub: 'test.cache.publish' } as const;

for (const transport of ['db', 'pubsub'] as const) {
  describe(`the ${transport === 'db' ? 'DbTagBus' : 'pub/sub'} transport under faults`, function () {
    this.timeout(0);

    let app: TestApp;
    let service: CacheService;
    let clock: sinon.SinonFakeTimers;
    let world: FaultWorld | undefined;

    const open = (tiering: Tiering, seed: number, rules: FaultRule[], mutation: Pick<FaultWorldOptions, 'cache'> = {}): FaultWorld => {
      world = new FaultWorld(service, { transport, tiering, seed, rules, ...mutation });
      return world;
    };

    /** The bound of the transport: the next tail with DbTagBus, the TTL with pub/sub. */
    const catchUp = async (current: FaultWorld, name: string): Promise<void> => {
      if (transport === 'db') await current.poll(name);
      else clock.tick(FAULT_TTL_MS + 1);
    };

    before(async () => {
      app = await bootCacheApp({
        cache: { bus: BUS[transport], orm: { tagLog: { pollMs: 3_600_000 } } },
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

    it(
      transport === 'db'
        ? 'a crash between commit and local apply leaves no stale read after the next tail'
        : 'a crash between commit and publish leaves a stale read until the TTL',
      async () => {
        const current = open('memory', 1, [{ point: POINT[transport], when: { nth: 1 }, effect: 'crash', replica: 'A' }]);
        const list = FAULT_READS[0];
        await current.poll('B');
        await current.replica('B').read(list.build);

        await current.write('A', () => FAULT_WRITES[0](current.random));

        expect(current.replicas.isCrashed('A')).to.eq(true);
        expect(current.faults.hits.map((hit) => hit.point)).to.deep.equal([POINT[transport]]);
        const fresh = await current.fresh(list.build);
        expect(await current.replica('B').read(list.build)).not.to.deep.equal(fresh);
        await catchUp(current, 'B');
        expect(await current.replica('B').read(list.build)).to.deep.equal(fresh);
      },
    );

    // Tiered, so A's entry from before the write survives the restart in the shared tier, and no other replica tails before A.
    it(
      transport === 'db'
        ? 'a writer restarted after a crash between commit and local apply is fresh after its own tail, tiered'
        : 'a writer restarted after a crash at publish is fresh after the TTL, tiered',
      async () => {
        const current = open('tiered', 4, [{ point: POINT[transport], when: { nth: 1 }, effect: 'crash', replica: 'A' }]);
        const list = FAULT_READS[0];
        await current.replica('A').read(list.build);

        await current.write('A', () => FAULT_WRITES[0](current.random));

        expect(current.replicas.isCrashed('A')).to.eq(true);
        const fresh = await current.fresh(list.build);
        current.restart('A');
        expect(await current.replica('A').read(list.build)).not.to.deep.equal(fresh);
        await catchUp(current, 'A');
        expect(await current.replica('A').read(list.build)).to.deep.equal(fresh);
      },
    );

    it(
      transport === 'db' ? 'a replica cut off during a write catches up on its next tail' : 'a replica cut off during a write loses the message until the TTL',
      async () => {
        const current = open('memory', 2, []);
        const list = FAULT_READS[0];
        await current.poll('B');
        await current.replica('B').read(list.build);
        current.partition('B');

        await current.write('A', () => FAULT_WRITES[0](current.random));
        current.heal('B');

        const fresh = await current.fresh(list.build);
        expect(await current.replica('B').read(list.build)).not.to.deep.equal(fresh);
        await catchUp(current, 'B');
        expect(await current.replica('B').read(list.build)).to.deep.equal(fresh);
      },
    );

    if (transport === 'db') {
      const APPEND_CRASH: FaultRule[] = [{ point: 'test.cache.append', when: { nth: 1 }, effect: 'crash', replica: 'A' }];

      /** P9: B holds the old rows; A dies after its autocommit write and before the log row; B tails, and the TTL passes. */
      const crashBeforeLogRow = async (current: FaultWorld): Promise<{ logged: boolean; afterTtl: unknown[]; fresh: unknown[] }> => {
        const list = FAULT_READS[0];
        await current.poll('B');
        await current.replica('B').read(list.build);
        const rows = await tagLogRows();
        await current.write('A', () => FAULT_WRITES[0](current.random));
        const logged = (await tagLogRows()) !== rows;
        await current.poll('B');
        clock.tick(FAULT_TTL_MS + 1);
        return { logged, afterTtl: await current.replica('B').read(list.build), fresh: await current.fresh(list.build) };
      };

      // BET8-C-R1: outside a transaction the write and its log row are two statements. Bounded by the TTL, not by the next tail.
      it('leaves the other replicas stale for at most the TTL after a crash between an autocommit write and its log row', async () => {
        const outcome = await crashBeforeLogRow(open('memory', 3, APPEND_CRASH));

        expect(world?.replicas.isCrashed('A')).to.eq(true);
        expect(outcome.logged).to.eq(false);
        expect(outcome.afterTtl).to.deep.equal(outcome.fresh);
      });

      it('P9 on M9: fails for a cache that keeps entries past their TTL', async () => {
        const outcome = await crashBeforeLogRow(open('memory', 3, APPEND_CRASH, { cache: (name, host) => new IgnoresTtlCache(name, host) }));

        expect(outcome.afterTtl).not.to.deep.equal(outcome.fresh);
      });
    }

    for (const tiering of ['memory', 'tiered'] as const) {
      it(`keeps its bound over ${faultSeeds().length} seeds, ${tiering}`, async () => {
        let crashes = 0;
        let reads = 0;
        for (const seed of faultSeeds()) {
          await resetFaultData();
          const current = open(tiering, seed, [{ point: POINT[transport], when: { probability: 0.2 }, effect: 'crash', replica: 'A' }]);
          const run = new SeedRun(current, FAULT_READS, FAULT_WRITES);
          await run.run(30, false, () => clock.tick(FAULT_TTL_MS + 1));
          await run.quiesce(() => clock.tick(FAULT_TTL_MS + 1));
          crashes += current.faults.hits.length;
          reads += run.reads;
          current.dispose();
          world = undefined;
        }

        expect(reads).to.be.above(0);
        expect(crashes).to.be.above(0);
      });
    }
  });
}
