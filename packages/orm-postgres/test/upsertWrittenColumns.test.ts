import 'mocha';
import * as chai from 'chai';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { BelongsTo, Connection, InsertBehaviour, Model, ModelBase, Orm, Primary, _prepareColumnDesc } from '@spinajs/orm';
import type { IColumnDescriptor, SingleRelation } from '@spinajs/orm';

import { ConnectionConf, FakePostgresDriver } from './fixture.js';

const expect = chai.expect;

const TABLES = new Map<string, IColumnDescriptor[]>([
  ['uwc_owner', [_prepareColumnDesc({ Name: 'id', Type: 'INT', PrimaryKey: true })]],
  ['uwc_owned', [_prepareColumnDesc({ Name: 'id', Type: 'INT', PrimaryKey: true }), _prepareColumnDesc({ Name: 'name', Nullable: true }), _prepareColumnDesc({ Name: 'owner_id', Type: 'INT', Nullable: true, IsForeignKey: true })]],
]);

/** The fake driver with table info for the models of this file. */
class TablePostgresDriver extends FakePostgresDriver {
  public tableInfo(table: string): Promise<IColumnDescriptor[]> {
    return Promise.resolve(TABLES.get(table) ?? []);
  }
}

@Connection('postgres')
@Model('uwc_owner')
class UwcOwner extends ModelBase {
  @Primary()
  public id: number;
}

@Connection('postgres')
@Model('uwc_owned')
class UwcOwned extends ModelBase {
  @Primary()
  public id: number;

  public name: string;

  public owner_id: number | null;

  @BelongsTo(UwcOwner, 'owner_id')
  public Owner: SingleRelation<UwcOwner>;
}

describe('postgres upsert of a model: the conflict clause updates only the columns the insert writes', function () {
  this.timeout(15000);

  let driver: TablePostgresDriver;

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(TablePostgresDriver).as('postgres');
    const orm = await DI.resolve(Orm);
    const connection = orm!.Connections.get('postgres');
    if (!(connection instanceof TablePostgresDriver)) throw new Error('not the table driver');
    driver = connection;
    driver.executed.length = 0;
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('leaves out a null foreign key whose relation is unset', async () => {
    await new UwcOwned({ id: 1, name: 'a', owner_id: null }).insert(InsertBehaviour.InsertOrUpdate);

    expect(driver.executed.map((e) => e.stmt)).to.deep.eq(['INSERT INTO "uwc_owned" ("id","name") VALUES (?,?) ON CONFLICT ("id") DO UPDATE SET "name" = EXCLUDED."name" RETURNING *']);
  });

  it('a model that writes no column but its key does nothing on conflict', async () => {
    const owned = new UwcOwned({ id: 1, owner_id: null });
    Reflect.set(owned, 'name', undefined);

    await owned.insert(InsertBehaviour.InsertOrUpdate);

    expect(driver.executed.map((e) => e.stmt)).to.deep.eq(['INSERT INTO "uwc_owned" ("id","name") VALUES (?,DEFAULT) ON CONFLICT ("id") DO NOTHING RETURNING *']);
  });
});
