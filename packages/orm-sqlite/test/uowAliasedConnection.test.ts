import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import _ from 'lodash';
import { OrmException } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';
import { SqliteOrmDriver } from '../src/index.js';
import { TEST_MIGRATION_TABLE_NAME, db } from './common.js';
import { mergeArrays } from './util.js';
import { bootUow, rows, UowOrder, UowOrderItem } from './uowFixture.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

/** `default`, `shop` and `billing` all name the connection `sqlite`; `sqlite-other` is another database. */
class AliasConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    _.mergeWith(
      this.Config,
      {
        logger: {
          targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
          rules: [{ name: '*', level: 'trace', target: 'Empty' }],
        },
        db: {
          StrictTableCheck: false,
          MigrationCheck: 'off',
          DefaultConnection: 'sqlite',
          Aliases: { shop: 'sqlite', billing: 'sqlite' },
          Connections: [
            { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: TEST_MIGRATION_TABLE_NAME } },
            { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite-other' },
          ],
        },
      },
      mergeArrays,
    );
  }
}

/** Runs `fn` with each model declared on the connection name given for it. */
async function declaredOn<T>(connections: Array<[typeof ModelBase, string]>, fn: () => Promise<T>): Promise<T> {
  const previous = connections.map(([model]) => [model, model.getModelDescriptor().Connection] as const);
  for (const [model, connection] of connections) model.getModelDescriptor().Connection = connection;
  try {
    return await fn();
  } finally {
    for (const [model, connection] of previous) model.getModelDescriptor().Connection = connection;
  }
}

function orderWithItems() {
  const order = new UowOrder({ Total: 1 });
  order.attach(new UowOrderItem({ Sku: 'A', Qty: 1 }));
  order.attach(new UowOrderItem({ Sku: 'B', Qty: 2 }));
  return order;
}

describe('ModelBase.save - a model on a connection alias', function () {
  this.timeout(10000);

  before(() => {
    DI.register(AliasConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });
  beforeEach(async () => {
    await bootUow();
  });
  afterEach(() => DI.clearCache());

  it('saves a new instance of a model declared on the default connection', async () => {
    await declaredOn([[UowOrder, 'default']], () => new UowOrder({ Total: 7 }).save());

    expect((await rows<{ Total: number }>('uow_order')).map((r) => r.Total)).to.deep.equal([7]);
  });

  it('saves a loaded instance of a model declared on an alias', async () => {
    await db().Connections.get('sqlite')!.insert().into('uow_order').values({ Total: 1, client_id: 0 });

    await declaredOn([[UowOrder, 'shop']], async () => {
      const order = await UowOrder.where('Total', 1).first();
      expect(order).to.not.eq(undefined);
      order.Total = 2;
      await order.save();
    });

    expect((await rows<{ Total: number }>('uow_order')).map((r) => r.Total)).to.deep.equal([2]);
  });

  it('saves a parent and its children declared on two aliases of one connection in one transaction', async () => {
    const order = orderWithItems();

    await declaredOn(
      [
        [UowOrder, 'shop'],
        [UowOrderItem, 'billing'],
      ],
      () => order.save(),
    );

    expect((await rows<{ Sku: string; order_id: number }>('uow_order_item')).map((r) => [r.Sku, r.order_id])).to.deep.equal([
      ['A', order.Id],
      ['B', order.Id],
    ]);
  });

  it('still refuses a graph on two different connections, also when one is named by an alias', async () => {
    await declaredOn([[UowOrderItem, 'sqlite-other']], async () => {
      await expect(orderWithItems().save()).to.be.rejectedWith(OrmException, 'save() cannot span connections: UowOrder is on connection sqlite but UowOrderItem is on sqlite-other');
    });

    await declaredOn(
      [
        [UowOrder, 'shop'],
        [UowOrderItem, 'sqlite-other'],
      ],
      async () => {
        await expect(orderWithItems().save()).to.be.rejectedWith(OrmException, 'save() cannot span connections: UowOrder is on connection shop but UowOrderItem is on sqlite-other');
      },
    );

    expect(await rows('uow_order')).to.have.length(0);
    expect(await rows('uow_order_item')).to.have.length(0);
  });
});
