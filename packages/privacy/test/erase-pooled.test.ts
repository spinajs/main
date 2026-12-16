import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { CaptureReadScope, QueryMiddleware } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { ErasureFailed, privacy } from '../src/index.js';
import type { ErasureReport } from '../src/index.js';
import { FlaggingCaptureScope, HidesARow } from './support/hides-a-row.js';
import { MYSQL_SERVER, POSTGRES, bootPooled } from './support/pooled.js';
import type { PooledApp } from './support/pooled.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Row = Record<string, unknown>;

const SEED: Record<string, Row[]> = {
  pooled_users: [
    { Id: 42, Email: 'ann@example.com', Name: 'Ann' },
    { Id: 7, Email: 'bob@example.com', Name: 'Bob' },
    { Id: 9, Email: 'cid@example.com', Name: 'Cid' },
  ],
  pooled_orders: [
    { Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 },
    { Id: 11, UserId: 42, DeliveryAddress: 'Main 1', Amount: 6 },
    { Id: 12, UserId: 7, DeliveryAddress: 'Side 2', Amount: 7 },
    { Id: 13, UserId: 9, DeliveryAddress: 'Far 3', Amount: 8 },
  ],
  pooled_newsletters: [
    { Id: 20, UserId: 42, Email: 'ann@example.com' },
    { Id: 21, UserId: 7, Email: 'bob@example.com' },
  ],
};

// The fixture models of support/db.ts that no relation reaches stay personal on sqlite.
const erase = (id: number): Promise<ErasureReport> => privacy().erase({ type: 'pooled_users', id }, { allowUnreachable: true });

/**
 * Keeps a transaction open on another pooled connection until the returned function is called, so a select the
 * erasure issues outside its own transaction cannot reuse the transaction's connection by chance.
 */
async function holdAConnection(driver: OrmDriver): Promise<() => Promise<void>> {
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  let holding = (): void => undefined;
  const held = new Promise<void>((resolve) => (holding = resolve));
  const done = driver.transaction(async () => {
    await driver.select().from('pooled_users').where('Id', 9);
    holding();
    await released;
  });
  await Promise.race([held, done]);
  return async () => {
    release();
    await done;
  };
}

for (const server of [POSTGRES, MYSQL_SERVER]) {
  describe(`erase on a pooled ${server.name} driver`, function () {
    this.timeout(120_000);

    let db: PooledApp;
    let release: () => Promise<void>;

    const row = async (table: string, id: number): Promise<Row | undefined> => (await db.driver.select<Row[]>().from(table).where('Id', id))[0];

    before(async function () {
      await server.require(this);
      db = await bootPooled(server, (c) => {
        c.register(FlaggingCaptureScope).as(CaptureReadScope);
        c.register(HidesARow).as(QueryMiddleware);
      });
    });

    after(async () => {
      await db?.dispose();
    });

    beforeEach(async () => {
      HidesARow.hidden = undefined;
      for (const [table, rows] of Object.entries(SEED)) {
        await db.driver.truncate(table);
        await db.driver.insert().into(table).values(rows);
      }
      release = await holdAConnection(db.driver);
    });

    afterEach(async () => {
      await release();
    });

    it('erases user 42 with the self-check inside the erase transaction', async () => {
      const report = await erase(42);

      expect(report.steps.filter((s) => s.action !== 'shared').every((s) => s.committed)).to.eq(true);
      expect(await row('pooled_users', 42)).to.include({ Email: 'erased:pooled_users:42', Name: null });
      expect(await row('pooled_orders', 10)).to.include({ DeliveryAddress: null, Amount: 5 });
      expect(await row('pooled_orders', 11)).to.include({ DeliveryAddress: null, Amount: 6 });
      expect(await row('pooled_newsletters', 20)).to.eq(undefined);
      expect(await row('pooled_users', 9)).to.include({ Email: 'cid@example.com', Name: 'Cid' });
      expect(await row('pooled_orders', 13)).to.include({ DeliveryAddress: 'Far 3' });
      expect(await row('pooled_newsletters', 21)).to.include({ Email: 'bob@example.com' });
    });

    it('fails closed when a filter hid an order from the write, and rolls the erasure back', async () => {
      HidesARow.hidden = { model: 'PooledOrder', id: 11 };

      const err: unknown = await erase(42).then(
        () => undefined,
        (e: unknown) => e,
      );

      if (!(err instanceof ErasureFailed)) throw new Error('expected ErasureFailed');
      expect(err.message).to.include('the self-check found PooledOrder rows 11 still hold personal data');
      expect([(await row('pooled_orders', 10))?.DeliveryAddress, (await row('pooled_users', 42))?.Email]).to.deep.eq(['Main 1', 'ann@example.com']);
      expect(await row('pooled_newsletters', 20)).to.not.eq(undefined);
    });

    it('erases two users at once, each in a transaction of its own', async () => {
      await Promise.all([erase(42), erase(7)]);

      expect(await row('pooled_users', 42)).to.include({ Email: 'erased:pooled_users:42' });
      expect(await row('pooled_users', 7)).to.include({ Email: 'erased:pooled_users:7' });
      expect([(await row('pooled_orders', 11))?.DeliveryAddress, (await row('pooled_orders', 12))?.DeliveryAddress]).to.deep.eq([null, null]);
      expect([await row('pooled_newsletters', 20), await row('pooled_newsletters', 21)]).to.deep.eq([undefined, undefined]);
      expect(await row('pooled_users', 9)).to.include({ Email: 'cid@example.com' });
    });
  });
}
