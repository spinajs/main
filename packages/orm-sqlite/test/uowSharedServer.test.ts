/* eslint-disable @typescript-eslint/no-explicit-any */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import _ from 'lodash';
import { Builder, ModelBase, ModelHook, Orm, OrmDriver, QueryContext } from '@spinajs/orm';
import type { ModelRowContext } from '@spinajs/orm';
import { SqliteOrmDriver } from '../src/index.js';
import { TEST_MIGRATION_TABLE_NAME } from './common.js';
import { mergeArrays } from './util.js';
import { bootUow, captureStatements, rows, UowOrder, UowOrderItem } from './uowFixture.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

/**
 * `sqlite` and `sqlite-shared` declare one server; `sqlite-alone` does not. sqlite has no schemas,
 * so a row routed through `sqlite` lands in its own database - which is what proves the routing:
 * the tables exist only there.
 */
class SharedServerConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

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
          // In-memory database: the tables come from migrations().up() or test DDL after the Orm boots.
          StrictTableCheck: false,
          MigrationCheck: 'off',
          Connections: [
            { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', SharedServer: 'memory', Migration: { Table: TEST_MIGRATION_TABLE_NAME } },
            { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite-shared', SharedServer: 'memory' },
            { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite-alone' },
          ],
        },
      },
      mergeArrays,
    );
  }
}

/** Runs `fn` with the order items declared on `connection`. */
async function itemsOn<T>(connection: string, fn: () => Promise<T>): Promise<T> {
  const descriptor = UowOrderItem.getModelDescriptor();
  const previous = descriptor.Connection;
  descriptor.Connection = connection;
  try {
    return await fn();
  } finally {
    descriptor.Connection = previous;
  }
}

function orderWithItems() {
  const order = new UowOrder({ Total: 1 });
  order.attach(new UowOrderItem({ Sku: 'A', Qty: 1 }));
  order.attach(new UowOrderItem({ Sku: 'B', Qty: 2 }));
  return order;
}

describe('ModelBase.save - connections on one server', function () {
  this.timeout(10000);

  before(() => {
    DI.register(SharedServerConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });
  beforeEach(async () => {
    await bootUow();
  });
  afterEach(() => DI.clearCache());

  it('writes the rows of another connection on the same server through the root transaction', async () => {
    const order = orderWithItems();

    const capture = captureStatements();
    await itemsOn('sqlite-shared', () => order.save());
    capture.restore();

    expect(capture.statements.filter((s) => s.context === QueryContext.Insert || s.context === QueryContext.InsertReturning)).to.have.length(3);
    expect((await rows<{ Sku: string; order_id: number }>('uow_order_item')).map((r) => [r.Sku, r.order_id])).to.deep.equal([
      ['A', order.Id],
      ['B', order.Id],
    ]);
  });

  it('rolls the rows of both connections back together', async () => {
    const order = orderWithItems();
    const model: { driver(): OrmDriver } = UowOrder as any;
    const driver = model.driver();
    const original = driver.execute.bind(driver);
    let seen = 0;
    driver.execute = async (builder: Builder<any>) => {
      seen += 1;
      if (seen === 3) {
        throw new Error('boom');
      }
      const result: unknown = await original(builder);
      return result;
    };

    try {
      await itemsOn('sqlite-shared', async () => {
        await expect(order.save()).to.be.rejectedWith('boom');
      });
    } finally {
      driver.execute = original;
    }

    expect(await rows('uow_order')).to.have.length(0);
    expect(await rows('uow_order_item')).to.have.length(0);
  });

  it('gives a row hook the connection the save writes through, with its transaction', async () => {
    const model: { driver(): OrmDriver } = UowOrder as any;
    const root = model.driver();
    const seen: string[] = [];
    class SharedHook extends ModelHook {
      public appliesTo(model: Class<ModelBase>): boolean {
        return model === UowOrderItem;
      }

      public beforeInsert(ctx: ModelRowContext): void {
        seen.push(`${ctx.event}:${String(ctx.driver === root)}:${String(ctx.driver.Transactions.Current !== undefined)}`);
      }

      public beforeUpdate(ctx: ModelRowContext): void {
        this.beforeInsert(ctx);
      }
    }
    const item = new UowOrderItem({ Sku: 'A', Qty: 1 });
    const order = new UowOrder({ Total: 1 });
    order.attach(item);

    DI.register(SharedHook).as(ModelHook);
    try {
      await itemsOn('sqlite-shared', async () => {
        await order.save();
        item.Sku = 'B';
        await order.save();
      });
    } finally {
      DI.unregister(SharedHook);
    }

    expect(seen).to.deep.eq(['beforeInsert:true:true', 'beforeUpdate:true:true']);
  });

  it('still refuses a connection that declares no shared server', async () => {
    await itemsOn('sqlite-alone', async () => {
      await expect(orderWithItems().save()).to.be.rejectedWith(/connection/);
    });
  });

  it('sharesServerWith: itself and a connection of its SharedServer, not one that declares none', async () => {
    const connections = (await DI.resolve(Orm)).Connections;
    const [own, shared, alone] = ['sqlite', 'sqlite-shared', 'sqlite-alone'].map((name) => connections.get(name)!);
    expect([own.sharesServerWith(own), own.sharesServerWith(shared), shared.sharesServerWith(own)]).to.deep.equal([true, true, true]);
    expect([own.sharesServerWith(alone), alone.sharesServerWith(own), alone.sharesServerWith(alone)]).to.deep.equal([false, false, true]);
  });
});
