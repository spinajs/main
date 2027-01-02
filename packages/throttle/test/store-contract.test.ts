import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';
import type { BackoffParams } from '@spinajs/util';
import { MemoryThrottleStore } from '../src/index.js';
import type { ThrottleGate, ThrottleStore } from '../src/index.js';
import { DbThrottleStore } from '../src/db.js';

const T0 = Date.UTC(2026, 5, 1, 10);
const BACKOFF: BackoffParams = { free: 3, baseDelayMs: 1000, maxDelayMs: 8000 };
const gate = (id: string, backoff = BACKOFF): ThrottleGate => ({ id, backoff });
const many = <T>(n: number, work: () => Promise<T>): Promise<T[]> => Promise.all(Array.from({ length: n }, work));

const STORES = [
  { name: 'MemoryThrottleStore', type: MemoryThrottleStore },
  { name: 'DbThrottleStore on sqlite, next to an empty read replica', type: DbThrottleStore, dialect: 'sqlite', Replicas: [{ Filename: ':memory:' }] },
  { name: 'DbThrottleStore on postgres', type: DbThrottleStore, dialect: 'pglite' },
] as const;

for (const { name, type, ...db } of STORES) {
  describe(`ThrottleStore contract: ${name}`, function () {
    this.timeout(60_000);

    let database: TestDatabase | undefined;
    let app: TestApp;
    let store: ThrottleStore;
    let clock: sinon.SinonFakeTimers;

    before(async () => {
      database = 'dialect' in db ? await createTestDatabase({ dialect: db.dialect }) : undefined;
      app = await createTestApp({ scope: 'child', config: database ? { db: { Connections: [{ ...database.config, Replicas: 'Replicas' in db ? [...db.Replicas] : [] }] } } : {} });
      await database?.migrate(app.container);
      store = await app.container.resolve<ThrottleStore>(type);
    });

    after(async () => {
      await app.dispose();
      await database?.dispose();
    });

    beforeEach(() => {
      clock = sinon.useFakeTimers({ now: T0, toFake: ['Date'] });
    });

    afterEach(() => clock.restore());

    it('lets the free attempts through, then makes the key wait and peeks the same', async () => {
      const gates = [gate('waits')];
      expect(await store.peek('login', gates, T0)).to.deep.equal({ allowed: true, clean: true });
      for (let i = 0; i < 3; i++) expect(await store.attempt('login', gates, [], T0)).to.deep.equal({ allowed: true });
      expect(await store.peek('login', gates, T0)).to.deep.equal({ allowed: false, retryAfterSeconds: 1 });
      expect(await store.attempt('login', gates, [], T0)).to.deep.equal({ allowed: false, retryAfterSeconds: 1 });
      expect(await store.peek('login', gates, T0 + 1000)).to.deep.equal({ allowed: true, clean: false });
    });

    it('lets exactly the free attempts through when 20 arrive at once', async () => {
      const verdicts = await many(20, () => store.attempt('login', [gate('burst')], [], T0));
      expect(verdicts.filter((v) => v.allowed)).to.have.length(3);
    });

    it('a success lowers the target by what was counted beside it and clears the rest', async () => {
      const [ip, account] = [gate('ip', { ...BACKOFF, free: 9 }), gate('account')];
      await store.attempt('login', [ip], [], T0);
      await store.attempt('login', [ip, account], ['account-ip'], T0);
      await store.succeed('login', [{ targets: [ip], by: ['account-ip'] }], ['account'], T0);
      expect(await store.peek('login', [account], T0)).to.deep.equal({ allowed: true, clean: true });
      expect(await store.peek('login', [ip], T0)).to.deep.equal({ allowed: true, clean: false });
    });

    it('counts the requests of a window and starts again after its end', async () => {
      for (const count of [1, 2, 3]) expect(await store.increment('window', 60)).to.deep.equal({ count, resetAt: T0 + 60_000 });
      expect(await store.increment('other', 60)).to.include({ count: 1 });
      clock.setSystemTime(T0 + 59_999);
      expect(await store.increment('window', 60)).to.deep.equal({ count: 4, resetAt: T0 + 60_000 });
      clock.setSystemTime(T0 + 60_000);
      expect(await store.increment('window', 60)).to.deep.equal({ count: 1, resetAt: T0 + 120_000 });
    });

    for (const when of ['on a new key', 'at the end of a window']) {
      it(`counts every one of 20 parallel requests in one window ${when}`, async () => {
        const key = `parallel ${when}`;
        if (when !== 'on a new key') {
          for (let i = 0; i < 7; i++) await store.increment(key, 60);
          clock.setSystemTime(T0 + 60_000);
        }
        const hits = await many(20, () => store.increment(key, 60));
        expect(new Set(hits.map((h) => h.resetAt))).to.deep.equal(new Set([Date.now() + 60_000]));
        expect(hits.filter((h) => h.count === 1)).to.have.length(1);
        expect(hits.filter((h) => h.count <= 5).length, 'a limit of 5').to.be.at.most(5);
        expect(await store.increment(key, 60)).to.include({ count: 21 });
      });
    }
  });
}
