import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, ForwardBelongsTo, forwardRef, Model, ModelBase, Orm, Primary, QueryContext, SingleRelation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('fbt_line')
class FbtLine extends ModelBase<FbtLine> {
  @Primary()
  public Id: number;

  // no declared key: the default comes from the target, which this class body cannot read yet
  @ForwardBelongsTo(
    forwardRef(() => FbtOrder),
    'order_id',
  )
  public Order: SingleRelation<ModelBase>;
}

@Connection('sqlite')
@Model('fbt_order')
class FbtOrder extends ModelBase<FbtOrder> {
  @Primary()
  public Code: string;

  public Total: number;
}

describe('sqlite @ForwardBelongsTo', function () {
  this.timeout(25000);

  before(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    await connection.executeOnDb('CREATE TABLE fbt_order (Code TEXT PRIMARY KEY, Total INTEGER NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE fbt_line (Id INTEGER PRIMARY KEY, order_id TEXT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb("INSERT INTO fbt_order VALUES ('A', 10)", [], QueryContext.Insert);
    await connection.executeOnDb("INSERT INTO fbt_line VALUES (1, 'A')", [], QueryContext.Insert);
    await orm.reloadTableInfo({ models: [FbtOrder, FbtLine] });
  });

  after(() => {
    DI.clearCache();
  });

  it('boots, and loads the target through query and list populate()', async () => {
    const eager = await FbtLine.query().populate('Order').firstOrFail();
    expect(eager.Order.Value).to.be.instanceOf(FbtOrder);
    expect(eager.Order.Value).to.include({ Code: 'A', Total: 10 });

    const lazy = await FbtLine.getOrFail(1);
    await lazy.Order.populate();
    expect(lazy.Order.Value).to.include({ Code: 'A', Total: 10 });
  });

  it('filters by the target', async () => {
    const lines = await FbtLine.query().whereExist('Order', function () {
      this.where('Total', 10);
    });
    expect(lines.map((l) => l.Id)).to.deep.eq([1]);
  });
});
