import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, HasMany, HasManyToMany, Model, ModelBase, Orm, Primary, QueryContext, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('rsk_line')
class RskLine extends ModelBase<RskLine> {
  @Primary()
  public Id: number;

  public order_no: number;
}

@Connection('sqlite')
@Model('rsk_tag')
class RskTag extends ModelBase<RskTag> {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
@Model('rsk_order_tag')
class RskOrderTag extends ModelBase<RskOrderTag> {
  @Primary()
  public Id: number;

  public order_no: number;

  public tag_id: number;
}

@Connection('sqlite')
@Model('rsk_order')
class RskOrder extends ModelBase<RskOrder> {
  @Primary()
  public Id: number;

  public No: number;

  @HasMany(RskLine, { foreignKey: 'order_no', primaryKey: 'No' })
  public Lines: Relation<RskLine, RskOrder>;

  @HasManyToMany(RskOrderTag, RskTag, { sourceModelPKey: 'No', junctionModelSourcePk: 'order_no', junctionModelTargetPk: 'tag_id' })
  public Tags: Relation<RskTag, RskOrder>;
}

const ids = (rows: Iterable<{ Id: number }>) => Array.from(rows, (r) => r.Id).sort((a, b) => a - b);

// Order 1 has No 2 and owns the line and the tag; order 2 has No 1 and owns nothing: the key would name the wrong order.
describe('sqlite to-many relation on a source column other than the primary key', function () {
  this.timeout(25000);

  before(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    for (const table of ['rsk_order (Id INTEGER PRIMARY KEY, No INTEGER NOT NULL)', 'rsk_line (Id INTEGER PRIMARY KEY, order_no INTEGER NOT NULL)', 'rsk_tag (Id INTEGER PRIMARY KEY)', 'rsk_order_tag (Id INTEGER PRIMARY KEY, order_no INTEGER NOT NULL, tag_id INTEGER NOT NULL)']) {
      await connection.executeOnDb(`CREATE TABLE ${table}`, [], QueryContext.Schema);
    }
    for (const row of ['rsk_order VALUES (1, 2), (2, 1)', 'rsk_line VALUES (5, 2)', 'rsk_tag VALUES (7)', 'rsk_order_tag VALUES (1, 2, 7)']) {
      await connection.executeOnDb(`INSERT INTO ${row}`, [], QueryContext.Insert);
    }
    await orm.reloadTableInfo({ models: [RskOrder, RskLine, RskTag, RskOrderTag] });
  });

  after(() => {
    DI.clearCache();
  });

  it('query populate() of a has-many', async () => {
    const orders = await RskOrder.query().populate('Lines');
    expect(orders.map((o) => [o.Id, ids(o.Lines)])).to.have.deep.members([
      [1, [5]],
      [2, []],
    ]);
  });

  for (const relation of ['Lines', 'Tags']) {
    it(`whereExist() and whereNotExists() of ${relation}`, async () => {
      expect(ids(await RskOrder.query().whereExist(relation))).to.deep.eq([1]);
      expect(ids(await RskOrder.query().whereNotExists(relation))).to.deep.eq([2]);
    });
  }

  it('static populate() by owner key and by owner', async () => {
    expect(ids(await RskOrder.populate<typeof RskLine>('Lines', 1))).to.deep.eq([5]);
    expect(ids(await RskOrder.populate<typeof RskLine>('Lines', 2))).to.deep.eq([]);
    expect(ids(await RskOrder.populate<typeof RskLine>('Lines', await RskOrder.getOrFail(1)))).to.deep.eq([5]);
    expect(ids(await RskOrder.populate<typeof RskTag>('Tags', 1))).to.deep.eq([7]);
  });
});
