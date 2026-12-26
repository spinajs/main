import { useTestApp } from '@spinajs/testing';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import '../src/bootstrap.js';
import { BelongsTo, Connection, HasManyToMany, Model, Primary } from '../src/decorators.js';
import { OrmConnectionMissing } from '../src/exceptions.js';
import { MODEL_STATIC_MIXINS, ModelBase } from '../src/model.js';
import { Orm } from '../src/orm.js';
import { Relation, SingleRelation } from '../src/relation-objects.js';
import { SubjectExecutor } from '../src/subject-executor.js';
import { SelectQueryBuilder } from '../src/builders.js';
import { ormApp, registerRelationHydrators } from './misc.js';
import { RawModel } from './mocks/models/RawModel.js';

@Connection('nowhere')
@Model('mc_item')
class McItem extends ModelBase<McItem> {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
@Model('TestTable1')
class McOwner extends ModelBase<McOwner> {
  @Primary()
  public Id: number;

  public item_id: number;

  @BelongsTo(McItem, 'item_id')
  public Item: SingleRelation<McItem>;

  @HasManyToMany(McItem, RawModel)
  public Raws: Relation<RawModel, McOwner>;
}

class Executor extends SubjectExecutor {
  public select() {
    return this.query(McItem, SelectQueryBuilder);
  }
}

describe('a model on a connection that is not configured', () => {
  useTestApp(() => ormApp({ register: registerRelationHydrators, resolve: [Orm] }));

  const sites: Record<string, () => unknown> = {
    'static driver()': () => MODEL_STATIC_MIXINS.driver.call(McItem),
    'driver() of an instance': () => new McItem().driver(),
    'Container of an instance': () => new McItem().Container,
    'populate() of a relation to it': () => McOwner.select().populate('Item'),
    'populate() of a many-to-many over it': () => McOwner.select().populate('Raws'),
    'a statement of the save() executor': () => new Executor({}).select(),
  };

  const missing = 'McItem: no ORM connection answers to "nowhere"';

  for (const [site, run] of Object.entries(sites)) {
    it(`${site} throws OrmConnectionMissing`, () => {
      expect(run).to.throw(OrmConnectionMissing, missing);
    });
  }

  it('save() rejects with OrmConnectionMissing', async () => {
    const error: unknown = await new McItem().save().catch((e: unknown) => e);

    expect(error).to.be.instanceOf(OrmConnectionMissing).with.property('message').that.includes(missing);
  });
});
