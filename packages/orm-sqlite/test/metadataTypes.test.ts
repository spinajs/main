import { Connection, HasMany, MetadataModel, MetadataRelation, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import type { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection } from './uowFixture.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('mt_meta')
class MtMeta extends MetadataModel<MtMeta> {
  public owner_id: number;
}

@Connection('sqlite')
@Model('mt_owner')
class MtOwner extends ModelBase<MtOwner> {
  @Primary()
  public Id: number;

  @HasMany(MtMeta, { foreignKey: 'owner_id', primaryKey: 'Id' })
  public Metadata: MetadataRelation<MtMeta, MtOwner>;
}

async function run(sql: string): Promise<void> {
  const driver = db().Connections.get('sqlite') as SqliteOrmDriver;
  await driver.executeOnDb(sql, [], QueryContext.Schema);
}

async function owner(): Promise<MtOwner> {
  const o = await MtOwner.getOrFail(1);
  await o.Metadata.populate();
  return o;
}

const rowOf = (o: MtOwner, key: string) => o.Metadata.find((m) => m.Key === key)!;

describe('sqlite: metadata value types', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE mt_owner (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE mt_meta (Id INTEGER PRIMARY KEY, Key TEXT NOT NULL, Type TEXT NOT NULL, Value TEXT NULL, owner_id INTEGER NOT NULL, UNIQUE (owner_id, Key))');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await run('DELETE FROM mt_meta');
    await run('DELETE FROM mt_owner');
    await run('INSERT INTO mt_owner (Id) VALUES (1)');
  });

  it('reads a fractional number back unchanged', async () => {
    const o = await owner();
    o.Metadata['rate'] = 4.5;
    await o.Metadata.update();

    const read = await owner();
    expect(read.Metadata['rate']).to.eq(4.5);
    expect(rowOf(read, 'rate').Type).to.eq('float');
  });

  it('keeps an integer a number', async () => {
    const o = await owner();
    o.Metadata['count'] = 4;
    await o.Metadata.update();

    const read = await owner();
    expect(read.Metadata['count']).to.eq(4);
    expect(rowOf(read, 'count').Type).to.eq('number');
  });
});
