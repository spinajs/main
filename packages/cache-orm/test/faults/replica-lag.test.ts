import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DefaultReplicaRouter, QueryContext, ReplicaRouter } from '@spinajs/orm';
import type { OrmDriver, QueryBuilder } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import type { TestApp } from '@spinajs/testing';
import { bootCacheApp, driverNamed, mainDriver, seed, sqlite } from '../support/app.js';
import { Invoice } from '../support/models.js';
import { FAULT_TTL_MS } from './world.js';

/** Sends every model select it may route to one replica, as a router with a lagging replica would. */
class LaggingRouter extends DefaultReplicaRouter {
  public replica: OrmDriver | undefined;

  public override pick(primary: OrmDriver, query: QueryBuilder): OrmDriver {
    return this.replica !== undefined && !this.needsPrimary(primary) ? this.replica : super.pick(primary, query);
  }
}

const COLUMNS = ['Id', 'customer_id', 'Status', 'Total'];

const valuesOf = (row: unknown): unknown[] =>
  COLUMNS.map((column) => {
    const value: unknown = typeof row === 'object' && row !== null ? Reflect.get(row, column) : null;
    return value;
  });

/** The replica catches up: it gets the primary's invoices. */
async function catchUp(replica: SqliteOrmDriver): Promise<void> {
  const rows: unknown = await mainDriver().executeOnDb(`SELECT ${COLUMNS.join(', ')} FROM invoice`, [], QueryContext.Select);
  await replica.executeOnDb('DELETE FROM invoice', [], QueryContext.Delete);
  for (const row of Array.isArray(rows) ? rows : []) {
    await replica.executeOnDb(`INSERT INTO invoice (${COLUMNS.join(', ')}) VALUES (?, ?, ?, ?)`, valuesOf(row), QueryContext.Insert);
  }
}

describe('a lagging read replica', function () {
  this.timeout(30_000);

  let app: TestApp;
  let lag: SqliteOrmDriver;
  let clock: sinon.SinonFakeTimers;

  const list = (): Promise<Invoice[]> => Promise.resolve(Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: FAULT_TTL_MS }));
  const uncached = (): Promise<Invoice[]> => Promise.resolve(Invoice.where('customer_id', 1).orderBy('Id'));
  const statuses = (rows: readonly Invoice[]): string[] => rows.map((row) => row.Status);

  const boot = async (replicaGuardMs?: number): Promise<void> => {
    app = await bootCacheApp({
      db: { DefaultConnection: 'main', Connections: [sqlite('main'), sqlite('lag')] },
      cache: replicaGuardMs === undefined ? {} : { orm: { replicaGuardMs } },
      register: (container) => container.register(LaggingRouter).as(ReplicaRouter),
    });
    const router = await app.resolve(ReplicaRouter);
    const replica = driverNamed('lag');
    if (!(router instanceof LaggingRouter) || !(replica instanceof SqliteOrmDriver)) throw new Error('the lagging replica did not boot');
    await replica.executeOnDb('CREATE TABLE invoice (Id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, Status TEXT NOT NULL, Total INTEGER NOT NULL)', [], QueryContext.Schema);
    lag = replica;
    router.replica = replica;
    await seed();
    await catchUp(lag);
    clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
  };

  afterEach(async () => {
    clock.restore();
    await app.dispose();
  });

  it('reads the primary on a miss inside the guard window, so the cache is never older than the replica', async () => {
    await boot();
    expect(statuses(await list())).to.deep.equal(['open', 'open']);

    await Invoice.update({ Status: 'paid' }).where('Id', 1);

    expect(statuses(await list())).to.deep.equal(['paid', 'open']);
    expect(statuses(await uncached())).to.deep.equal(['open', 'open']);
    await catchUp(lag);
    expect(statuses(await list())).to.deep.equal(statuses(await uncached()));
  });

  it('stores the old rows of the replica without the guard, until the TTL ends them', async () => {
    await boot(0);
    await list();

    await Invoice.update({ Status: 'paid' }).where('Id', 1);

    expect(statuses(await list())).to.deep.equal(['open', 'open']);
    await catchUp(lag);
    expect(statuses(await list())).to.deep.equal(['open', 'open']);
    expect(statuses(await uncached())).to.deep.equal(['paid', 'open']);
    clock.tick(FAULT_TTL_MS + 1);
    expect(statuses(await list())).to.deep.equal(['paid', 'open']);
  });

  it('bounds a lag longer than the guard window by the TTL', async () => {
    await boot();
    await list();

    await Invoice.update({ Status: 'paid' }).where('Id', 1);
    clock.tick(5_001);

    expect(statuses(await list())).to.deep.equal(['open', 'open']);
    await catchUp(lag);
    expect(statuses(await list())).to.deep.equal(['open', 'open']);
    clock.tick(FAULT_TTL_MS + 1);
    expect(statuses(await list())).to.deep.equal(['paid', 'open']);
  });
});
