import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, ExistsRelationHandler, HasMany, ICompilerOutput, Model, ModelBase, Orm, Primary, RawQuery, Relation, RelationType, WhereBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('erh_item')
class ErhItem extends ModelBase<ErhItem> {
  @Primary()
  public Id: number;

  public order_id: number;
}

@Connection('sqlite')
@Model('erh_order')
class ErhOrder extends ModelBase<ErhOrder> {
  @Primary()
  public Id: number;

  @HasMany(ErhItem, { foreignKey: 'order_id' })
  public Items: Relation<ErhItem, ErhOrder>;
}

/** Answers from a counter column instead of a sub-query. */
class CounterExistsRelationHandler extends ExistsRelationHandler {
  public get Type() {
    return RelationType.Many;
  }

  public apply(builder: WhereBuilder<ErhOrder>): undefined {
    builder.where(new RawQuery('ItemCount > 0'));
    return undefined;
  }
}

describe('sqlite custom ExistsRelationHandler', () => {
  before(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    await DI.resolve(Orm);
  });

  after(() => {
    DI.unregister(CounterExistsRelationHandler);
    DI.clearCache();
  });

  it('a handler registered for a built-in relation type replaces the built-in one', () => {
    const sql = () => (ErhOrder.query().whereExist('Items').toDB() as ICompilerOutput).expression;
    expect(sql()).to.contain('EXISTS');

    DI.register(CounterExistsRelationHandler).as(ExistsRelationHandler);

    expect(sql()).to.contain('ItemCount').and.not.to.contain('EXISTS');
  });
});
