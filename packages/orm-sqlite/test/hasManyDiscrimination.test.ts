import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, DiscriminationMap, HasMany, Model, ModelBase, Orm, Primary, QueryContext, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('hmd_payment')
class HmdCard extends ModelBase<HmdCard> {
  @Primary()
  public Id: number;

  public Method: string;

  public order_id: number;
}

@Connection('sqlite')
@Model('hmd_payment')
@DiscriminationMap('Method', [{ Key: 'card', Value: HmdCard }])
class HmdPayment extends ModelBase<HmdPayment> {
  @Primary()
  public Id: number;

  public Method: string;

  public order_id: number;
}

@Connection('sqlite')
@Model('hmd_order')
class HmdOrder extends ModelBase<HmdOrder> {
  @Primary()
  public Id: number;

  // the same column name as the discriminator of the payments
  public Method: string;

  @HasMany(HmdPayment, { foreignKey: 'order_id' })
  public Payments: Relation<HmdPayment, HmdOrder>;
}

describe('sqlite populate() of a has-many whose target has a discrimination map', function () {
  this.timeout(25000);

  before(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    await connection.executeOnDb('CREATE TABLE hmd_order (Id INTEGER PRIMARY KEY, Method TEXT NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE hmd_payment (Id INTEGER PRIMARY KEY, Method TEXT NOT NULL, order_id INTEGER NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb("INSERT INTO hmd_order VALUES (1, 'card')", [], QueryContext.Insert);
    await connection.executeOnDb("INSERT INTO hmd_payment VALUES (1, 'card', 1), (2, 'cash', 1)", [], QueryContext.Insert);
    await orm.reloadTableInfo({ models: [HmdOrder, HmdPayment, HmdCard] });
  });

  after(() => {
    DI.clearCache();
  });

  it('maps the children, not the owners', async () => {
    const [order] = await HmdOrder.query().populate('Payments');

    expect(order).to.be.instanceOf(HmdOrder);
    expect(Array.from(order.Payments, (p) => p.constructor)).to.deep.eq([HmdCard, HmdPayment]);
  });
});
