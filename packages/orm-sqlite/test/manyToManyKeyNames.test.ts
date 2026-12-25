import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, HasManyToMany, Model, ModelBase, Orm, Primary, QueryContext, Relation, SingleRelation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('mkn_tag')
class MknTag extends ModelBase<MknTag> {
  @Primary()
  public TagId: number;

  public Label: string;
}

@Connection('sqlite')
@Model('mkn_order_tag')
class MknOrderTag extends ModelBase<MknOrderTag> {
  @Primary()
  public Id: number;

  @BelongsTo('MknOrder', 'order_id')
  public Order: SingleRelation<ModelBase>;

  @BelongsTo(MknTag, 'tag_id')
  public Tag: SingleRelation<MknTag>;
}

@Connection('sqlite')
@Model('mkn_order')
class MknOrder extends ModelBase<MknOrder> {
  @Primary()
  public Id: number;

  @HasManyToMany(MknOrderTag, MknTag, { junctionModelSourcePk: 'order_id', junctionModelTargetPk: 'tag_id' })
  public Tags: Relation<MknTag, MknOrder>;

  // the same relation, its target named by string
  @HasManyToMany(MknOrderTag, 'MknTag', { junctionModelSourcePk: 'order_id', junctionModelTargetPk: 'tag_id' })
  public NamedTags: Relation<MknTag, MknOrder>;
}

const labels = (tags: Iterable<{ Label: string }>) => Array.from(tags, (t) => t.Label);

describe('sqlite many-to-many between models whose keys have different names', function () {
  this.timeout(25000);

  before(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    for (const table of ['mkn_order (Id INTEGER PRIMARY KEY)', 'mkn_tag (TagId INTEGER PRIMARY KEY, Label TEXT NOT NULL)', 'mkn_order_tag (Id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, tag_id INTEGER NOT NULL)']) {
      await connection.executeOnDb(`CREATE TABLE ${table}`, [], QueryContext.Schema);
    }
    for (const row of ['mkn_order VALUES (1), (2)', "mkn_tag VALUES (7, 'red'), (8, 'blue')", 'mkn_order_tag VALUES (1, 1, 7), (2, 2, 8)']) {
      await connection.executeOnDb(`INSERT INTO ${row}`, [], QueryContext.Insert);
    }
    await orm.reloadTableInfo({ models: [MknOrder, MknTag, MknOrderTag] });
  });

  after(() => {
    DI.clearCache();
  });

  for (const relation of ['Tags', 'NamedTags'] as const) {
    it(`${relation}: query, list and static populate()`, async () => {
      const eager = await MknOrder.where('Id', 1).populate(relation).firstOrFail();
      expect(labels(eager[relation])).to.deep.eq(['red']);

      const order = await MknOrder.getOrFail(1);
      await order[relation].populate();
      expect(labels(order[relation])).to.deep.eq(['red']);

      expect(labels(await MknOrder.populate<typeof MknTag>(relation, 1))).to.deep.eq(['red']);
    });

    it(`${relation}: whereExist() with a condition on the target`, async () => {
      const orders = await MknOrder.query().whereExist<MknTag>(relation, function () {
        this.where('Label', 'blue');
      });
      expect(orders.map((o) => o.Id)).to.deep.eq([2]);
    });
  }
});
