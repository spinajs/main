import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, HasMany, Model, ModelBase, OneToManyRelationList, Orm, Primary, QueryContext, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('rto_line')
class RtoLine extends ModelBase<RtoLine> {
  @Primary()
  public Id: number;

  public order_id: number;
}

class RtoKeyedList<T extends ModelBase, O extends ModelBase> extends OneToManyRelationList<T, O> {
  public get Keys(): unknown[] {
    return Array.from(this, (member): unknown => member.PrimaryKeyValue);
  }
}

@Connection('sqlite')
@Model('rto_order')
class RtoOrder extends ModelBase<RtoOrder> {
  @Primary()
  public Id: number;

  @HasMany(RtoLine, { foreignKey: 'order_id', type: RtoKeyedList })
  public Lines: Relation<RtoLine, RtoOrder>;
}

describe('sqlite relation option `type`', function () {
  this.timeout(25000);

  before(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    await connection.executeOnDb('CREATE TABLE rto_order (Id INTEGER PRIMARY KEY)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE rto_line (Id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb('INSERT INTO rto_order VALUES (1)', [], QueryContext.Insert);
    await connection.executeOnDb('INSERT INTO rto_line VALUES (1, 1), (2, 1)', [], QueryContext.Insert);
    await orm.reloadTableInfo({ models: [RtoOrder, RtoLine] });
  });

  after(() => {
    DI.clearCache();
  });

  it('is the list class of a new model', () => {
    expect(new RtoOrder().Lines).to.be.instanceOf(RtoKeyedList);
  });

  it('is the list class a query populate() fills', async () => {
    const order = await RtoOrder.query().populate('Lines').firstOrFail();

    expect(order.Lines).to.be.instanceOf(RtoKeyedList);
    expect(order.Lines).to.have.property('Keys').that.deep.eq([1, 2]);
    expect(order.Lines.Populated).to.eq(true);
  });
});
