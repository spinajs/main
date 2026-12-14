import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, createQuery, extractModelDescriptor, InsertQueryBuilder, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('ak_coded')
class AkCoded extends ModelBase<AkCoded> {
  @Primary()
  public Code: string;

  public Name: string;
}

@Connection('sqlite')
@Model('ak_pair')
class AkPair extends ModelBase<AkPair> {
  @Primary()
  public A: string;

  @Primary()
  public B: string;
}

@Connection('sqlite')
@Model('ak_numbered')
class AkNumbered extends ModelBase<AkNumbered> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('ak_defaulted')
class AkDefaulted extends ModelBase<AkDefaulted> {
  @Primary()
  public Code: string;

  public Name: string;
}

@Connection('sqlite')
@Model('ak_assigned')
class AkAssigned extends ModelBase<AkAssigned> {
  @Primary({ generated: 'assigned' })
  public Code: string;

  public Name: string;
}

async function refusal(run: () => PromiseLike<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  return undefined;
}

describe('sqlite insert of an auto primary key with no generator', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  const rowsOf = (table: string) => connection.select().from(table).asRaw<Array<Record<string, unknown>>>();

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    for (const ddl of [
      'CREATE TABLE ak_coded (Code TEXT PRIMARY KEY, Name TEXT NOT NULL)',
      'CREATE TABLE ak_pair (A TEXT, B TEXT, PRIMARY KEY (A, B))',
      'CREATE TABLE ak_numbered (Id INTEGER PRIMARY KEY, Name TEXT NOT NULL)',
      "CREATE TABLE ak_defaulted (Code TEXT PRIMARY KEY DEFAULT 'x', Name TEXT NOT NULL)",
      'CREATE TABLE ak_assigned (Code TEXT PRIMARY KEY, Name TEXT NOT NULL)',
    ]) {
      await connection.executeOnDb(ddl, [], QueryContext.Schema);
    }
    await orm.reloadTableInfo({ models: [AkCoded, AkPair, AkNumbered, AkDefaulted, AkAssigned] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('no generator: refuses an instance insert of a TEXT key without a value, and stores nothing', async () => {
    const err = await refusal(() => new AkCoded({ Name: 'a' }).insert());

    expect(err).to.be.instanceOf(InvalidArgument);
    expect((err as Error).message).to.eq(
      "model AkCoded, insert into ak_coded: primary key Code is generated: 'auto', but sqlite generates only an INTEGER PRIMARY KEY, so the row would store NULL; give Code a value, or declare @Primary({ generated: 'uuid' }) or @Primary({ generated: 'assigned' })",
    );
    expect(await rowsOf('ak_coded')).to.deep.eq([]);
  });

  it('no generator: refuses a static insert with a null key and a bulk insert with one row missing the key', async () => {
    const single = await refusal(() => AkCoded.insert({ Code: null, Name: 'b' }));
    const bulk = await refusal(() => AkCoded.insert([{ Code: 'c', Name: 'c' }, { Name: 'd' }]));

    expect(single).to.be.instanceOf(InvalidArgument);
    expect((single as Error).message).to.contain('primary key Code');
    expect(bulk).to.be.instanceOf(InvalidArgument);
    expect((bulk as Error).message).to.contain('primary key Code');
    expect(await rowsOf('ak_coded')).to.deep.eq([]);
  });

  it('no generator: refuses a composite key-only insert without values', async () => {
    const err = await refusal(() => new AkPair().insert());

    expect(err).to.be.instanceOf(InvalidArgument);
    expect((err as Error).message).to.contain('model AkPair, insert into ak_pair: primary key A');
    expect(await rowsOf('ak_pair')).to.deep.eq([]);
  });

  it('no generator: refuses a composite key part also when the descriptor flags it AutoIncrement, as a manifest can', async () => {
    const parts = extractModelDescriptor(AkPair)?.Columns.filter((c) => c.PrimaryKey) ?? [];
    expect(parts.map((c) => c.Name)).to.deep.eq(['A', 'B']);
    parts.forEach((c) => (c.AutoIncrement = true));
    try {
      const err = await refusal(() => new AkPair({ A: 'a' }).insert());

      expect((err as Error).message).to.contain('primary key B');
      expect(await rowsOf('ak_pair')).to.deep.eq([]);
    } finally {
      parts.forEach((c) => (c.AutoIncrement = false));
    }
  });

  it('no generator: refuses an explicit null key also when the column has a default', async () => {
    const err = await refusal(() => createQuery(AkDefaulted, InsertQueryBuilder).query.values({ Code: null, Name: 'n' }));

    expect((err as Error).message).to.contain('model AkDefaulted, insert into ak_defaulted: primary key Code');
    expect(await rowsOf('ak_defaulted')).to.deep.eq([]);
  });

  it('no generator needed: an INTEGER PRIMARY KEY without a value still inserts and reports the key', async () => {
    const numbered = new AkNumbered({ Name: 'n' });
    await numbered.insert();

    expect(numbered.Id).to.eq(1);
    expect(await rowsOf('ak_numbered')).to.deep.eq([{ Id: 1, Name: 'n' }]);
  });

  it('no generator needed: a key with a column default inserts without a value', async () => {
    await new AkDefaulted({ Name: 'd' }).insert();

    expect(await rowsOf('ak_defaulted')).to.deep.eq([{ Code: 'x', Name: 'd' }]);
  });

  it('no generator needed: an assigned key with a value inserts', async () => {
    await new AkAssigned({ Code: 'k', Name: 'k' }).insert();

    expect(await rowsOf('ak_assigned')).to.deep.eq([{ Code: 'k', Name: 'k' }]);
  });
});
