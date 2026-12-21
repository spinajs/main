import { DI } from '@spinajs/di';
import { Connection, extractModelDescriptor, InsertBehaviour, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

@Connection('sqlite')
@Model('ucu_phrase')
class UcuPhrase extends ModelBase<UcuPhrase> {
  @Primary()
  public Id: number;

  public Key: string;

  public Lang: string;

  public Value: string;
}

@Connection('sqlite')
@Model('ucu_partial')
class UcuPartial extends ModelBase<UcuPartial> {
  @Primary()
  public Id: number;

  public Key: string;

  public Lang: string;
}

@Connection('sqlite')
@Model('ucu_partial_single')
class UcuPartialSingle extends ModelBase<UcuPartialSingle> {
  @Primary()
  public Id: number;

  public Key: string;
}

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

const columnOf = (model: typeof ModelBase, name: string) => extractModelDescriptor(model)?.Columns.find((c) => c.Name === name);

describe('sqlite upsert of a model with a composite unique index', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    for (const ddl of [
      'CREATE TABLE ucu_phrase (Id INTEGER PRIMARY KEY AUTOINCREMENT, "Key" TEXT NOT NULL, Lang TEXT NOT NULL, Value TEXT)',
      'CREATE UNIQUE INDEX ucu_phrase_idx ON ucu_phrase ("Key", Lang)',
      'CREATE TABLE ucu_partial (Id INTEGER PRIMARY KEY, "Key" TEXT, Lang TEXT)',
      'CREATE UNIQUE INDEX ucu_partial_idx ON ucu_partial ("Key", Lang) WHERE Lang IS NOT NULL',
      'CREATE TABLE ucu_partial_single (Id INTEGER PRIMARY KEY, "Key" TEXT)',
      'CREATE UNIQUE INDEX ucu_partial_single_idx ON ucu_partial_single ("Key") WHERE "Key" IS NOT NULL',
    ]) {
      await connection().executeOnDb(ddl, [], QueryContext.Schema);
    }
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await connection().executeOnDb('DELETE FROM ucu_phrase', [], QueryContext.Delete);
  });

  after(() => {
    DI.clearCache();
  });

  it('an instance upsert without its key updates the row with the same composite unique key', async () => {
    await new UcuPhrase({ Key: 'a', Lang: 'pl', Value: '1' }).insert(InsertBehaviour.InsertOrUpdate);
    await new UcuPhrase({ Key: 'a', Lang: 'pl', Value: '2' }).insert(InsertBehaviour.InsertOrUpdate);

    const stored = await rows<{ Key: string; Lang: string; Value: string }>('ucu_phrase');
    expect(stored.map(({ Key, Lang, Value }) => ({ Key, Lang, Value }))).to.deep.equal([{ Key: 'a', Lang: 'pl', Value: '2' }]);
  });

  it('Model.insert(data, InsertOrUpdate) without the key updates the row with the same composite unique key', async () => {
    await UcuPhrase.insert({ Key: 'a', Lang: 'pl', Value: '1' }, InsertBehaviour.InsertOrUpdate);
    await UcuPhrase.insert({ Key: 'a', Lang: 'pl', Value: '2' }, InsertBehaviour.InsertOrUpdate);

    const stored = await rows<{ Key: string; Lang: string; Value: string }>('ucu_phrase');
    expect(stored.map(({ Key, Lang, Value }) => ({ Key, Lang, Value }))).to.deep.equal([{ Key: 'a', Lang: 'pl', Value: '2' }]);
  });

  it('reflects the composite unique index on each of its columns', () => {
    expect(columnOf(UcuPhrase, 'Key')?.UniqueConstraints).to.deep.equal(['ucu_phrase_idx']);
    expect(columnOf(UcuPhrase, 'Lang')?.UniqueConstraints).to.deep.equal(['ucu_phrase_idx']);
    expect(columnOf(UcuPhrase, 'Key')?.Unique).to.eq(false);
    expect(columnOf(UcuPhrase, 'Value')?.UniqueConstraints).to.eq(undefined);
  });

  it('a partial unique index is not a conflict target', () => {
    expect(columnOf(UcuPartial, 'Key')?.UniqueConstraints).to.eq(undefined);
    expect(columnOf(UcuPartial, 'Lang')?.UniqueConstraints).to.eq(undefined);
    expect(columnOf(UcuPartialSingle, 'Key')?.Unique).to.eq(true);
    expect(columnOf(UcuPartialSingle, 'Key')?.UniqueConstraints).to.deep.equal([]);
  });
});
