import { DI } from '@spinajs/di';
// MetadataRelation is a value import: the relation decorator reads the property's emitted design type.
import { Connection, HasMany, MetadataModel, MetadataRelation, Model, ModelBase, Primary } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('mjc_meta')
class MjcMeta extends MetadataModel<MjcMeta> {
  public owner_code: number;
}

/** Joins its metadata on `Code`, not on its primary key. */
@Connection('sqlite')
@Model('mjc_owner')
class MjcOwner extends ModelBase<MjcOwner> {
  @Primary()
  public Id: number;

  public Code: number;

  @HasMany(MjcMeta, { foreignKey: 'owner_code', primaryKey: 'Code' })
  public Metadata: MetadataRelation<MjcMeta, MjcOwner>;
}

describe('sqlite: MetadataRelation.delete() of a relation that names its own join column', function () {
  this.timeout(10000);

  before(() => registerUowConnection());
  beforeEach(async () => {
    await bootUow();
    const schema = db().Connections.get('sqlite')!.schema();
    await schema.createTable('mjc_owner', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.int('Code');
    });
    await schema.createTable('mjc_meta', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Key');
      t.string('Value');
      t.string('Type');
      t.int('owner_code');
    });
    await db().reloadTableInfo();
  });
  afterEach(() => DI.clearCache());

  it("deletes the owner's entry, not the one of the owner whose join column equals its primary key", async () => {
    await MjcOwner.insert([
      { Id: 1, Code: 2 },
      { Id: 2, Code: 1 },
    ]);
    const owners = [await MjcOwner.where({ Id: 1 }).first(), await MjcOwner.where({ Id: 2 }).first()];
    for (const owner of owners) {
      owner.Metadata['theme'] = `of ${owner.Id}`;
      await owner.Metadata.sync();
    }

    await owners[0].Metadata.delete('theme');

    expect((await rows<{ Value: string }>('mjc_meta')).map((r) => r.Value)).to.deep.eq(['of 2']);
  });
});
