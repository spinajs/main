import { AsyncLocalStorage } from 'node:async_hooks';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Clock, DbClock, DbTimeSource, DurableSystemClock } from '../src/index.js';
import { FakeClock } from '../src/testing/index.js';

describe('FakeClock', () => {
  it('starts at the given instant and fires timers on advance', async () => {
    const clock = new FakeClock('2026-01-05T10:00:00Z');
    const fired: number[] = [];
    clock.setTimeout(() => fired.push(clock.now()), 1500);
    const h = clock.setInterval(() => fired.push(-1), 1000);
    await clock.advance(2000);
    clock.clearInterval(h);
    expect(fired).to.deep.eq([-1, Date.parse('2026-01-05T10:00:01.500Z'), -1]);
  });

  it('jumps without firing timers on set', () => {
    const clock = new FakeClock(0);
    let fired = false;
    clock.setTimeout(() => (fired = true), 1000);
    clock.set(5000);
    expect(clock.now()).to.eq(5000);
    expect(fired).to.eq(false);
  });

  it('sleep resolves on abort and clears its timer', async () => {
    const clock = new FakeClock(0);
    const ac = new AbortController();
    const p = clock.sleep(10_000, ac.signal);
    ac.abort();
    await p;
    expect(clock.pendingTimers).to.eq(0);
  });

  describe('settleWithin', () => {
    const settled = (p: Promise<unknown>) => {
      const seen = { done: false };
      void p.then(() => (seen.done = true));
      return seen;
    };

    for (const [what, work] of [
      ['resolves', () => Promise.resolve('value')],
      ['rejects', () => Promise.reject(new Error('failed'))],
    ] as const) {
      it(`ends without an error as soon as the work ${what}, and leaves no timer`, async () => {
        const clock = new FakeClock(0);
        expect(await clock.settleWithin(work(), 10_000)).to.eq(undefined);
        expect(clock.pendingTimers).to.eq(0);
      });
    }

    it('ends at the limit while the work still runs', async () => {
      const clock = new FakeClock(0);
      const wait = settled(clock.settleWithin(new Promise(() => undefined), 10_000));
      await clock.advance(9_999);
      expect(wait.done).to.eq(false);
      await clock.advance(1);
      expect(wait.done).to.eq(true);
    });

    it('takes a rejection that comes after the limit', async () => {
      const clock = new FakeClock(0);
      let fail!: (err: Error) => void;
      const work = new Promise((_resolve, reject) => (fail = reject));
      const wait = settled(clock.settleWithin(work, 1000));
      await clock.advance(1000);
      expect(wait.done).to.eq(true);
      const unhandled: unknown[] = [];
      const listen = (err: unknown) => unhandled.push(err);
      process.on('unhandledRejection', listen);
      try {
        fail(new Error('late'));
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        process.off('unhandledRejection', listen);
      }
      expect(unhandled).to.deep.eq([]);
    });
  });

  it('db source reports local time plus skew', async () => {
    const clock = new FakeClock(1_000_000);
    clock.dbSkewMs = -30_000;
    expect(await clock.dbSource.read()).to.eq(970_000);
  });
});

describe('DbClock', () => {
  beforeEach(() => DI.clearCache());

  it('tracks the offset between local and database time', async () => {
    const clock = new FakeClock(1_000_000);
    clock.dbSkewMs = 45_000;
    DI.register(() => clock).as(Clock);
    DI.register(() => clock.dbSource).as(DbTimeSource);
    const db = DI.resolve(DbClock);
    expect(await db.sync()).to.eq(1_045_000);
    await clock.advance(1000);
    expect(db.now()).to.eq(1_046_000);
    expect(db.offset).to.eq(45_000);
  });

  it('does not count the wait before the database reads its clock as a difference', async () => {
    const clock = new FakeClock(1_000_000);
    const read = async () => {
      await clock.advance(1500);
      return clock.now() + 45_000;
    };
    DI.register(() => clock).as(Clock);
    DI.register(() => ({ read })).as(DbTimeSource);
    const db = DI.resolve(DbClock);
    const time = await db.sync();
    expect(db.offset).to.eq(45_000);
    expect(db.now()).to.eq(time);
  });

  it('stays behind the database by the way back of the answer, never ahead', async () => {
    const clock = new FakeClock(1_000_000);
    const read = async () => {
      const time = clock.now() + 45_000;
      await clock.advance(20);
      return time;
    };
    DI.register(() => clock).as(Clock);
    DI.register(() => ({ read })).as(DbTimeSource);
    const db = DI.resolve(DbClock);
    await db.sync();
    expect(db.offset).to.eq(44_980);
  });

  describe('fresh', () => {
    const T = 1_000_000;
    const request = new AsyncLocalStorage<string>();
    let clock: FakeClock;
    let db: DbClock;
    let reads: { store: string | undefined; answer: (skewMs: number) => void; fail: (err: Error) => void }[];
    let failures: unknown[];
    const fresh = () => request.run('caller', () => db.fresh((err) => failures.push(err)));
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    beforeEach(() => {
      reads = [];
      failures = [];
      clock = new FakeClock(T);
      const read = () =>
        new Promise<number>((resolve, reject) => {
          const at = clock.now();
          reads.push({ store: request.getStore(), answer: (skewMs) => resolve(at + skewMs), fail: reject });
        });
      DI.register(() => clock).as(Clock);
      DI.register(() => ({ read })).as(DbTimeSource);
      db = DI.resolve(DbClock);
    });

    it('waits for the first read, which concurrent callers share', async () => {
      const both = Promise.all([fresh(), fresh()]);
      reads[0].answer(5000);
      expect(await both).to.deep.eq([T + 5000, T + 5000]);
      expect(reads).to.have.length(1);
    });

    it('rejects when the first read fails, and the next call reads again', async () => {
      const first = fresh();
      reads[0].fail(new Error('db down'));
      expect(await first.catch((err: Error) => err.message)).to.eq('db down');
      const second = fresh();
      reads[1].answer(5000);
      expect(await second).to.eq(T + 5000);
      expect(failures).to.deep.eq([]);
    });

    it('needs no read of its own while sync() ran in the last minute', async () => {
      const synced = db.sync();
      reads[0].answer(5000);
      await synced;
      clock.set(T + 59_999);
      expect(await fresh()).to.eq(T + 64_999);
      expect(reads).to.have.length(1);
    });

    it('answers from the old offset after a minute, while one read outside the context of the caller refreshes it', async () => {
      const first = fresh();
      reads[0].answer(5000);
      await first;
      clock.set(T + 60_000);
      expect(await Promise.all([fresh(), fresh()])).to.deep.eq([T + 65_000, T + 65_000]);
      expect(reads.map((r) => r.store)).to.deep.eq(['caller', undefined]);
      reads[1].answer(9000);
      await settle();
      expect(await fresh()).to.eq(T + 69_000);
    });

    it('reports a refresh that failed, keeps the offset and reads again a minute later', async () => {
      const first = fresh();
      reads[0].answer(5000);
      await first;
      clock.set(T + 60_000);
      await fresh();
      const down = new Error('db down');
      reads[1].fail(down);
      await settle();
      expect(failures).to.deep.eq([down]);
      expect(await fresh()).to.eq(T + 65_000);
      expect(reads).to.have.length(2);
      clock.set(T + 120_000);
      await fresh();
      expect(reads).to.have.length(3);
    });
  });
});

describe('DurableSystemClock', () => {
  it('reports wall time', () => {
    expect(Math.abs(new DurableSystemClock().now() - Date.now())).to.be.lessThan(1000);
  });

  it('does not fire a timer of 30 days at once', async () => {
    const clock = new DurableSystemClock();
    let fired = false;
    const handle = clock.setTimeout(() => (fired = true), 30 * 24 * 60 * 60 * 1000);
    await clock.sleep(20);
    clock.clearTimeout(handle);
    expect(fired).to.eq(false);
  });
});
