import 'mocha';
import { isDeepStrictEqual } from 'node:util';
import { expect } from 'chai';
import { CacheService, TagBus, stampBumps } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import type { TestApp } from '@spinajs/testing';
import { bootCacheApp } from '../support/app.js';
import { CountingStore, EarlyAckClient, ForwardingStore, SkipUnopenedCache, TokenPerReadStore, ZeroOnLossStore } from './mutants.js';
import { FAULT_READS, FAULT_WRITES, FaultWorld, FaultyDbTagBus, FaultyInProcessTagBus, OutageStore, resetFaultData, tagsOf } from './world.js';
import type { FaultWorldOptions } from './world.js';

const BUS = { db: 'FaultyDbTagBus', pubsub: 'FaultyInProcessTagBus' } as const;
const LIST = FAULT_READS[0];

/** A client of the shared tier whose bump arrives a macrotask later, as over a network; it answers once the bump is there. */
class SlowClient extends ForwardingStore {
  public override async bump(bumps: readonly TagBump[]): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await this.tier.bump(bumps);
  }
}

/**
 * P6 and P8 in the shared tier: B stores an entry there and is cut off; A, which never read, writes; C, started after
 * the write and never told of it, reads the shared tier, where it holds nothing above. Only A's own apply can have
 * bumped the tier, so no other replica repairs what the writer missed.
 */
async function writerReachesSharedTier(current: FaultWorld): Promise<boolean> {
  current.replica('A');
  await current.poll('B');
  await current.replica('B').read(LIST.build);
  current.partition('B');
  await current.write('A', () => FAULT_WRITES[0](current.random));
  return isDeepStrictEqual(await current.replica('C').read(LIST.build), await current.fresh(LIST.build));
}

/**
 * P7: B stores an entry in the shared tier, the write's bump reaches the tier, the tier loses the versions, C reads it.
 * B reads before any tail of it ran: a first tail applies the seed's own log rows, and an entry stored after them holds
 * versions that a tier reading a lost version as '0' (M7) never matches again.
 */
async function lostVersion(current: FaultWorld): Promise<boolean> {
  await current.replica('B').read(LIST.build);
  await current.write('A', () => FAULT_WRITES[0](current.random));
  await current.poll('C');
  await current.lower.loseVersions(tagsOf(LIST));
  return isDeepStrictEqual(await current.replica('C').read(LIST.build), await current.fresh(LIST.build));
}

/** P7: the token after a loss, against every token handed out before it. */
async function newTokenAfterLoss(tier: OutageStore): Promise<boolean> {
  const seen = new Set(await tier.versions(['t']));
  await tier.bump(stampBumps(['t']));
  for (const version of await tier.versions(['t'])) seen.add(version);
  await tier.loseVersions(['t']);
  const [after] = await tier.versions(['t']);
  return after !== undefined && !seen.has(after);
}

/** P7: a store started again (a new instance, as after a restart) against every token the old one handed out. */
async function newTokenAfterRestart(start: () => OutageStore): Promise<boolean> {
  const before = start();
  const seen = new Set(await before.versions(['t']));
  await before.bump(stampBumps(['t']));
  for (const version of await before.versions(['t'])) seen.add(version);
  const [after] = await start().versions(['t']);
  return after !== undefined && !seen.has(after);
}

/** P7: two readers of a tag the tier never saw, at the same moment; in one process this is the single-process case only. */
async function oneTokenForTwoReaders(tier: OutageStore): Promise<boolean> {
  const [first, second] = await Promise.all([tier.versions(['n']), tier.versions(['n'])]);
  return isDeepStrictEqual(first, second);
}

for (const transport of ['db', 'pubsub'] as const) {
  describe(`the shared tier's versions, ${transport === 'db' ? 'DbTagBus' : 'pub/sub'}`, function () {
    this.timeout(30_000);

    let app: TestApp;
    let service: CacheService;
    let world: FaultWorld | undefined;

    const open = (seed: number, mutation: Pick<FaultWorldOptions, 'cache' | 'lower' | 'client'> = {}): FaultWorld => {
      world = new FaultWorld(service, { transport, tiering: 'tiered', seed, rules: [], ...mutation });
      return world;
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
    });

    afterEach(() => {
      world?.dispose();
      world = undefined;
    });

    // CA-03-F2. Fails for a cache that bumps only the stores this process has read through.
    it('P6: a write of a replica that never read reaches the shared tier', async () => {
      expect(await writerReachesSharedTier(open(5))).to.eq(true);
    });

    it('P6 on M6: fails for a cache that skips the stores it has not read through', async () => {
      expect(await writerReachesSharedTier(open(5, { cache: (name, host) => new SkipUnopenedCache(name, host) }))).to.eq(false);
    });

    // P1 and P8 where no upper tier can hide a late lower tier: C never had the entry. Fails for a client, or a tier,
    // that lets the write return before the shared tier has its bump.
    it('P8: the shared tier holds the bump of the writer when the write returns, also over a slow client', async () => {
      expect(await writerReachesSharedTier(open(7, { client: (lower) => new SlowClient(lower) }))).to.eq(true);
    });

    it('P8 on M1b: fails for a client that acknowledges a bump before the shared tier has it', async () => {
      expect(await writerReachesSharedTier(open(7, { client: (lower) => new EarlyAckClient(lower) }))).to.eq(false);
    });

    // CA-03-F1, plan A K1. Fails when a version the tier no longer holds matches the one an old entry carries.
    it('P7: an entry whose tag version the shared tier lost is a miss', async () => {
      expect(await lostVersion(open(6))).to.eq(true);
    });

    it('P7 on M7: fails for a tier that reads a lost version as 0', async () => {
      expect(await lostVersion(open(6, { lower: new ZeroOnLossStore() }))).to.eq(false);
    });
  });
}

describe('the version contract of a shared tier (plan A K1)', () => {
  it('P7: gives a tag whose version it lost a token it never handed out', async () => {
    expect(await newTokenAfterLoss(new OutageStore())).to.eq(true);
  });

  it('P7 on M7: fails for a tier that hands out 0 again', async () => {
    expect(await newTokenAfterLoss(new ZeroOnLossStore())).to.eq(false);
  });

  // Redis: a version key that is gone stands for a restart without persistence (CA3 R11, its server suite).
  it('P7: a tier started again hands out no token of the one before it', async () => {
    expect(await newTokenAfterRestart(() => new OutageStore())).to.eq(true);
  });

  it('P7 on M7c: fails for a tier whose tokens are a counter without the instance id', async () => {
    expect(await newTokenAfterRestart(() => new CountingStore())).to.eq(false);
  });

  // The single-process case only: two readers cannot interleave in one event loop. The race is CA3's server test
  // "hands two connections that read a tag without a key at the same moment one token".
  it('P7: hands two first readers of a tag one token', async () => {
    expect(await oneTokenForTwoReaders(new OutageStore())).to.eq(true);
  });

  it('P7 on M7b: fails for a tier that mints a token on every read', async () => {
    expect(await oneTokenForTwoReaders(new TokenPerReadStore())).to.eq(false);
  });
});
