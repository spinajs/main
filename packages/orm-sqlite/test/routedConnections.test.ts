import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { ConnectionRouter, executeSql, Orm, OrmConnectionMissing, sql } from '@spinajs/orm';
import type { Builder, ModelBase, OrmDriver } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import _ from 'lodash';
import { SqliteOrmDriver } from '../src/index.js';
import { TEST_MIGRATION_TABLE_NAME } from './common.js';
import { mergeArrays } from './util.js';
import { bootUow, UowOrder, UowOrderItem, UowTag } from './uowFixture.js';
import { UowMigration_2026_07_26_00_00_00 } from './migrations/UowMigration_2026_07_26_00_00_00.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

/** Two in-memory databases: a row is where its statement ran, nowhere else. */
class TwoDatabases extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
        db: {
          StrictTableCheck: false,
          MigrationCheck: 'off',
          Connections: [
            { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: TEST_MIGRATION_TABLE_NAME } },
            { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite-b' },
          ],
        },
      },
      mergeArrays,
    );
  }
}

class PerModel extends ConnectionRouter {
  public readonly byModel = new Map<string, string>();
  public readonly byName = new Map<string, string>();
  public readonly seen: Array<[string | undefined, string]> = [];
  public fail: 'throw' | 'undefined' | undefined;

  public route(model: Class<ModelBase> | undefined, base: string): string {
    this.seen.push([model?.name, base]);
    if (this.fail === 'throw') throw new Error('router down');
    // a router that breaks its contract
    if (this.fail === 'undefined') return undefined as unknown as string;
    return (model ? this.byModel.get(model.name) : this.byName.get(base)) ?? base;
  }
}

interface IRan {
  on: string;
  sql: string;
  inTransaction: boolean;
}

function orm(): Orm {
  const found = DI.get(Orm);
  if (!found) throw new Error('the Orm is not resolved');
  return found;
}

function conn(name: string): OrmDriver {
  const driver = orm().Connections.get(name);
  if (!driver) throw new Error(`no connection ${name}`);
  return driver;
}

function router(): PerModel {
  const found = orm().Router;
  if (!(found instanceof PerModel)) throw new Error('the Orm did not take the registered router');
  return found;
}

/** Records every statement of both connections, with whether that connection had a transaction open for it. */
function record(): IRan[] {
  const ran: IRan[] = [];
  for (const name of ['sqlite', 'sqlite-b']) {
    const driver = conn(name);
    const original = driver.execute.bind(driver);
    driver.execute = async (builder: Builder<unknown>) => {
      const compiled = builder.toDB();
      const out = Array.isArray(compiled) ? compiled[0] : compiled;
      ran.push({ on: name, sql: String(out?.expression ?? ''), inTransaction: driver.Transactions.Current !== undefined });
      const result: unknown = await original(builder);
      return result;
    };
  }
  return ran;
}

async function rowsOn(name: string, table: string): Promise<Array<Record<string, unknown>>> {
  return await conn(name).select().from(table).asRaw<Array<Record<string, unknown>>>();
}

describe('routed connections: statements run on the connection the router names', function () {
  this.timeout(20000);

  before(() => {
    DI.register(TwoDatabases).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    DI.register(PerModel).as(ConnectionRouter);
  });

  beforeEach(async () => {
    await bootUow();
    await new UowMigration_2026_07_26_00_00_00().up(conn('sqlite-b'));
  });

  afterEach(() => DI.clearCache());

  after(() => {
    DI.unregister(TwoDatabases);
    DI.unregister(PerModel);
  });

  it('runs the many-to-many junction read on the connection the router names for the junction model', async () => {
    const order = new UowOrder({ Total: 1 });
    await order.insert();
    const tag = new UowTag({ Name: 'red' });
    await tag.insert();
    router().byModel.set('UowOrderTag', 'sqlite-b');
    await conn('sqlite-b').insert().into('uow_order_tag').values({ order_id: order.Id, tag_id: tag.Id, Note: 'b' });
    await conn('sqlite-b').insert().into('uow_tag').values({ Id: tag.Id, Name: 'red' });
    const ran = record();
    router().seen.length = 0;

    await UowOrder.where('Id', order.Id).populate('Tags');

    expect(router().seen).to.deep.include(['UowOrderTag', 'sqlite']);
    const junction = ran.filter((r) => r.sql.includes('uow_order_tag'));
    expect(junction.length, JSON.stringify(ran)).to.be.greaterThan(0);
    expect(junction.every((r) => r.on === 'sqlite-b'), JSON.stringify(junction)).to.equal(true);
  });

  it("runs UnitOfWork.save() of a routed root on the routed connection, inside that connection's transaction", async () => {
    for (const m of ['UowOrder', 'UowOrderItem', 'UowStrictItem', 'UowOrderTag', 'UowTag']) router().byModel.set(m, 'sqlite-b');
    const ran = record();

    await new UowOrder({ Total: 7 }).save();

    const inserts = ran.filter((r) => r.sql.toLowerCase().startsWith('insert') && r.sql.includes('uow_order'));
    expect(inserts.map((r) => [r.on, r.inTransaction])).to.deep.equal([['sqlite-b', true]]);
    expect(await rowsOn('sqlite', 'uow_order')).to.have.length(0);
    expect((await rowsOn('sqlite-b', 'uow_order')).map((r) => r.Total)).to.deep.equal([7]);
  });

  it('runs executeSql() on the connection the router names for the name asked', async () => {
    await conn('sqlite-b').insert().into('uow_tag').values({ Name: 'only-on-b' });
    router().byName.set('sqlite', 'sqlite-b');

    const rows = await executeSql(sql<{ Name: string }>`SELECT Name FROM uow_tag`, { connection: 'sqlite' });

    expect(rows).to.deep.equal([{ Name: 'only-on-b' }]);
  });

  it("hands the router the model in the instance Container getter, and answers the routed driver's container", () => {
    router().byModel.set('UowOrder', 'sqlite-b');
    router().seen.length = 0;

    const container = new UowOrder().Container;

    expect(container).to.equal(conn('sqlite-b').Container);
    expect(container).to.not.equal(conn('sqlite').Container);
    expect(router().seen).to.deep.include(['UowOrder', 'sqlite']);
  });

  it('refuses a save() whose member the router sends to another connection (one transaction, one connection)', async () => {
    router().byModel.set('UowOrderItem', 'sqlite-b');
    const order = new UowOrder({ Total: 1 });
    order.attach(new UowOrderItem({ Sku: 'A', Qty: 1 }));

    const outcome = await order.save().then(
      () => 'saved',
      (e: Error) => e.message,
    );

    expect(outcome).to.match(/cannot span connections/);
    expect(await rowsOn('sqlite-b', 'uow_order_item')).to.have.length(0);
  });

  it('never falls back to the base connection when the router throws or answers undefined', async () => {
    router().fail = 'throw';
    expect(() => UowOrder.query()).to.throw('router down');
    router().fail = 'undefined';
    expect(() => UowOrder.query()).to.throw(OrmConnectionMissing);
    expect(() => new UowOrder().driver()).to.throw(OrmConnectionMissing);
    await expect(Promise.resolve().then(() => UowOrder.transaction(() => Promise.resolve(1)))).to.be.rejectedWith(OrmConnectionMissing);
    await expect(executeSql(sql`SELECT 1`, { connection: 'sqlite' })).to.be.rejectedWith(OrmConnectionMissing);
    router().fail = undefined;
  });
});
