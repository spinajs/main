import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, InsertBehaviour, Int64, Model, ModelBase, OrmException, Primary, QueryContext, UniqueViolation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('iou_auto')
class IouAuto extends ModelBase<IouAuto> {
  @Primary()
  public Id: number | null | undefined;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_assigned')
class IouAssigned extends ModelBase<IouAssigned> {
  @Primary({ generated: 'assigned' })
  public Id: number | string | null | undefined;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_text')
class IouText extends ModelBase<IouText> {
  @Primary()
  public Id: string | null | undefined;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_uuid')
class IouUuid extends ModelBase<IouUuid> {
  @Primary({ generated: 'uuid' })
  public Id: string | null | undefined;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_int64')
class IouInt64 extends ModelBase<IouInt64> {
  @Primary()
  @Int64()
  public Id: string | null | undefined;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_bigint')
class IouBigInt extends ModelBase<IouBigInt> {
  @Primary()
  @Int64('bigint')
  public Id: bigint | null | undefined;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_pair')
class IouPair extends ModelBase<IouPair> {
  @Primary()
  public A: number;

  @Primary()
  public B: number | null | undefined;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_coded')
class IouCoded extends ModelBase<IouCoded> {
  @Primary()
  public Id: number | null | undefined;

  public Code: string;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_ncoded')
class IouNCoded extends ModelBase<IouNCoded> {
  @Primary()
  public Id: number;

  public Code: string | null;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_slugged')
class IouSlugged extends ModelBase<IouSlugged> {
  @Primary()
  public Id: number;

  public Code: string;

  public Slug: string;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_nokey')
class IouNoKey extends ModelBase<IouNoKey> {
  public Code: string;

  public Name: string;
}

@Connection('sqlite')
@Model('iou_tcoded')
class IouTCoded extends ModelBase<IouTCoded> {
  @Primary({ generated: 'assigned' })
  public Id: string;

  public Code: string;

  public Name: string;
}

function sqlite(): SqliteOrmDriver {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return connection;
}

async function run(sql: string): Promise<void> {
  await sqlite().executeOnDb(sql, [], QueryContext.Schema);
}

async function rowsOf(table: string): Promise<unknown> {
  return sqlite().executeOnDb(`SELECT * FROM ${table} ORDER BY 1, 2`, [], QueryContext.Select);
}

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

/** The writes `model.insertOrUpdate()` sends, and the error it rejected with. */
async function insertOrUpdate(model: ModelBase) {
  const capture = captureStatements();
  try {
    await model.insertOrUpdate();
    return { error: undefined, writes: writes(capture.statements) };
  } catch (error) {
    return { error, writes: writes(capture.statements) };
  } finally {
    capture.restore();
  }
}

describe('sqlite: insertOrUpdate() takes 0 as a key where insert() would store it', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE iou_auto (Id INTEGER PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE iou_assigned (Id INT PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE iou_text (Id TEXT PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE iou_uuid (Id TEXT PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE iou_int64 (Id INTEGER PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE iou_bigint (Id INTEGER PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE iou_pair (A INTEGER, B INTEGER, Name TEXT NULL, PRIMARY KEY (A, B))');
    await run('CREATE TABLE iou_coded (Id INTEGER PRIMARY KEY, Code TEXT NOT NULL UNIQUE, Name TEXT NULL)');
    await run('CREATE TABLE iou_tcoded (Id TEXT PRIMARY KEY, Code TEXT NOT NULL UNIQUE, Name TEXT NULL)');
    await run('CREATE TABLE iou_ncoded (Id INTEGER PRIMARY KEY, Code TEXT NULL UNIQUE, Name TEXT NULL)');
    await run('CREATE TABLE iou_slugged (Id INTEGER PRIMARY KEY, Code TEXT NOT NULL UNIQUE, Slug TEXT NOT NULL UNIQUE, Name TEXT NULL)');
    await run('CREATE TABLE iou_nokey (Code TEXT NULL UNIQUE, Name TEXT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['iou_auto', 'iou_assigned', 'iou_text', 'iou_uuid', 'iou_int64', 'iou_bigint', 'iou_pair', 'iou_coded', 'iou_tcoded', 'iou_ncoded', 'iou_slugged', 'iou_nokey']) {
      await run(`DELETE FROM ${table}`);
    }
    await run("INSERT INTO iou_auto VALUES (5, 'stored5')");
    await run("INSERT INTO iou_assigned VALUES (0, 'stored0'), (5, 'stored5')");
    await run("INSERT INTO iou_text VALUES ('', 'storedE'), ('k', 'storedK')");
    await run("INSERT INTO iou_uuid VALUES ('', 'storedE'), ('k', 'storedK')");
    await run("INSERT INTO iou_pair VALUES (1, 0, 'stored0'), (1, 2, 'stored2')");
    await run("INSERT INTO iou_coded VALUES (1, 'a', 'storedA')");
    await run("INSERT INTO iou_tcoded VALUES ('k', 'a', 'storedA')");
    await run("INSERT INTO iou_ncoded VALUES (5, NULL, 'stored5')");
    await run("INSERT INTO iou_slugged VALUES (1, 'a', 's', 'storedA')");
  });

  after(() => {
    DI.clearCache();
  });

  describe('updates the row that has the key', () => {
    it('an assigned numeric key 0', async () => {
      const out = await insertOrUpdate(new IouAssigned({ Id: 0, Name: 'new' }));

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['UPDATE `iou_assigned` SET `Name` = ? WHERE `Id` = ?', ['new', 0]]]);
      expect(await rowsOf('iou_assigned')).to.deep.eq([
        { Id: 0, Name: 'new' },
        { Id: 5, Name: 'stored5' },
      ]);
    });

    it('a composite key with a part 0', async () => {
      const out = await insertOrUpdate(new IouPair({ A: 1, B: 0, Name: 'new' }));

      expect(out.writes).to.deep.eq([['UPDATE `iou_pair` SET `Name` = ? WHERE ( `A` = ? AND `B` = ? )', ['new', 1, 0]]]);
    });

    it('a key that is not 0 or empty, as before', async () => {
      expect((await insertOrUpdate(new IouAuto({ Id: 5, Name: 'new' }))).writes).to.deep.eq([['UPDATE `iou_auto` SET `Name` = ? WHERE `Id` = ?', ['new', 5]]]);
      expect((await insertOrUpdate(new IouText({ Id: 'k', Name: 'new' }))).writes).to.deep.eq([['UPDATE `iou_text` SET `Name` = ? WHERE `Id` = ?', ['new', 'k']]]);
      expect((await insertOrUpdate(new IouUuid({ Id: 'k', Name: 'new' }))).writes).to.deep.eq([['UPDATE `iou_uuid` SET `Name` = ? WHERE `Id` = ?', ['new', 'k']]]);
    });
  });

  describe('inserts where insert() generates or refuses the key', () => {
    it('a composite key with a part null or undefined is not a key: it takes the insert path, which sqlite refuses for the NULL key part', async () => {
      for (const B of [null, undefined]) {
        const out = await insertOrUpdate(new IouPair({ A: 1, B, Name: 'new' }));

        expect(out.writes).to.deep.eq([]);
        expect(out.error).to.be.instanceOf(InvalidArgument);
        expect((out.error as Error).message).to.match(/^model IouPair, insert into iou_pair: primary key B is generated: 'auto', but sqlite generates only an INTEGER PRIMARY KEY/);
      }
    });

    it('an empty auto text key inserts, as insert() does (left to the database on MySQL, PostgreSQL and MSSQL)', async () => {
      const out = await insertOrUpdate(new IouText({ Id: '', Name: 'new' }));

      expect(out.writes).to.deep.eq([['INSERT INTO `iou_text` (`Id`,`Name`) VALUES (?,?)  RETURNING `Id`', ['', 'new']]]);
      // SQLite stores '' as given, so with the row '' stored the insert fails on the key, loudly, as before.
      expect(out.error).to.be.instanceOf(UniqueViolation);
      expect(await rowsOf('iou_text')).to.deep.eq([
        { Id: '', Name: 'storedE' },
        { Id: 'k', Name: 'storedK' },
      ]);
    });

    it('an AUTO_INCREMENT Int64 key of zero, a string or a bigint, inserts as the number 0 does', async () => {
      const text = await insertOrUpdate(new IouInt64({ Id: '0', Name: 'new' }));
      const big = await insertOrUpdate(new IouBigInt({ Id: 0n, Name: 'new' }));

      expect(text.writes.map(([sql]) => sql)).to.deep.eq(['INSERT INTO `iou_int64` (`Id`,`Name`) VALUES (?,?)  RETURNING `Id`']);
      expect(big.writes.map(([sql]) => sql)).to.deep.eq(['INSERT INTO `iou_bigint` (`Id`,`Name`) VALUES (?,?)  RETURNING `Id`']);
    });

    it('an AUTO_INCREMENT key 0, which MySQL generates a key for, inserts as before', async () => {
      const out = await insertOrUpdate(new IouAuto({ Id: 0, Name: 'new' }));

      expect(out.writes).to.deep.eq([['INSERT INTO `iou_auto` (`Id`,`Name`) VALUES (?,?)  RETURNING `Id`', [0, 'new']]]);
    });

    it('an AUTO_INCREMENT key null or undefined inserts and gets the generated key, as before', async () => {
      for (const Id of [null, undefined]) {
        const model = new IouAuto({ Id, Name: 'new' });
        const out = await insertOrUpdate(model);

        expect(out.writes).to.deep.eq([['INSERT INTO `iou_auto` (`Name`) VALUES (?)  RETURNING `Id`', ['new']]]);
        expect(model.Id).to.be.a('number').and.not.eq(5);
      }
    });

    it('an empty uuid key, which insert() replaces with a new uuid, inserts as before', async () => {
      const model = new IouUuid({ Id: '', Name: 'new' });
      const out = await insertOrUpdate(model);

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.have.length(1);
      expect(out.writes[0][0]).to.eq('INSERT INTO `iou_uuid` (`Id`,`Name`) VALUES (?,?)');
      expect(model.Id).to.match(/^[0-9a-f-]{36}$/);
    });

    it('an assigned key null, undefined or empty is refused by insert(), as before', async () => {
      for (const Id of [null, undefined, '']) {
        const out = await insertOrUpdate(new IouAssigned({ Id, Name: 'new' }));

        expect(out.error).to.be.instanceOf(OrmException).and.have.property('message').that.contains('must be assigned before insert');
        expect(out.writes).to.deep.eq([]);
      }
    });

    it('an assigned key 0 without a row is inserted after its UPDATE reached none, as any other key without a row is', async () => {
      await run('DELETE FROM iou_assigned');
      const out = await insertOrUpdate(new IouAssigned({ Id: 0, Name: 'new' }));

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([
        ['UPDATE `iou_assigned` SET `Name` = ? WHERE `Id` = ?', ['new', 0]],
        ['INSERT INTO `iou_assigned` (`Id`,`Name`) VALUES (?,?)', [0, 'new']],
      ]);
      expect(await rowsOf('iou_assigned')).to.deep.eq([{ Id: 0, Name: 'new' }]);
    });
  });

  describe('static insert(row, InsertOrUpdate) conflicts on the one unique column the row carries, else on the key', () => {
    async function staticUpsert(fn: () => PromiseLike<unknown>) {
      const capture = captureStatements();
      try {
        await fn();
        return { error: undefined, writes: writes(capture.statements) };
      } catch (error) {
        return { error, writes: writes(capture.statements) };
      } finally {
        capture.restore();
      }
    }

    it('a table keyed only by its rowid key updates the stored row', async () => {
      const out = await staticUpsert(() => IouAuto.insert({ Id: 5, Name: 'new' }, InsertBehaviour.InsertOrUpdate));

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['INSERT INTO `iou_auto` (`Id`,`Name`) VALUES (?,?) ON CONFLICT(`Id`) DO UPDATE SET `Name` = excluded.`Name` RETURNING *;', [5, 'new']]]);
      expect(await rowsOf('iou_auto')).to.deep.eq([{ Id: 5, Name: 'new' }]);
    });

    it('a row without its key on a table without a unique column inserts', async () => {
      const out = await staticUpsert(() => IouAuto.insert({ Name: 'new' }, InsertBehaviour.InsertOrUpdate));

      expect(out.error).to.eq(undefined);
      expect(await rowsOf('iou_auto')).to.have.length(2);
    });

    it('a row without its key conflicts on the unique column, as before', async () => {
      const out = await staticUpsert(() => IouCoded.insert({ Code: 'a', Name: 'new' }, InsertBehaviour.InsertOrUpdate));

      expect(out.error).to.eq(undefined);
      expect(out.writes.map(([sql]) => sql)).to.deep.eq(['INSERT INTO `iou_coded` (`Code`,`Name`) VALUES (?,?) ON CONFLICT(`Code`) DO UPDATE SET `Code` = excluded.`Code`,`Name` = excluded.`Name` RETURNING *;']);
      expect(await rowsOf('iou_coded')).to.deep.eq([{ Id: 1, Code: 'a', Name: 'new' }]);
    });

    it('a row with another key and a stored unique value updates the row that holds the value, as before', async () => {
      const out = await staticUpsert(() => IouCoded.insert({ Id: 9, Code: 'a', Name: 'new' }, InsertBehaviour.InsertOrUpdate));

      expect(out.error).to.eq(undefined);
      expect(out.writes.map(([sql]) => sql)).to.deep.eq(['INSERT INTO `iou_coded` (`Id`,`Code`,`Name`) VALUES (?,?,?) ON CONFLICT(`Code`) DO UPDATE SET `Code` = excluded.`Code`,`Name` = excluded.`Name` RETURNING *;']);
      expect(await rowsOf('iou_coded')).to.deep.eq([{ Id: 1, Code: 'a', Name: 'new' }]);
    });

    it('a text key flagged unique and a unique column: a row with another key updates the row that holds the value', async () => {
      const out = await staticUpsert(() => IouTCoded.insert({ Id: 'z', Code: 'a', Name: 'new' }, InsertBehaviour.InsertOrUpdate));

      expect(out.error).to.eq(undefined);
      expect(out.writes.map(([sql]) => sql)).to.deep.eq(['INSERT INTO `iou_tcoded` (`Id`,`Code`,`Name`) VALUES (?,?,?) ON CONFLICT(`Code`) DO UPDATE SET `Code` = excluded.`Code`,`Name` = excluded.`Name` RETURNING *;']);
      expect(await rowsOf('iou_tcoded')).to.deep.eq([{ Id: 'k', Code: 'a', Name: 'new' }]);
    });

    it('a table with a composite key and no unique column updates the stored row', async () => {
      const out = await staticUpsert(() => IouPair.insert({ A: 1, B: 2, Name: 'new' }, InsertBehaviour.InsertOrUpdate));

      expect(out.error).to.eq(undefined);
      expect(out.writes.map(([sql]) => sql)).to.deep.eq(['INSERT INTO `iou_pair` (`A`,`B`,`Name`) VALUES (?,?,?) ON CONFLICT(`A`,`B`) DO UPDATE SET `Name` = excluded.`Name` RETURNING *;']);
      expect(await rowsOf('iou_pair')).to.deep.eq([
        { A: 1, B: 0, Name: 'stored0' },
        { A: 1, B: 2, Name: 'new' },
      ]);
    });

    it('a row with its key and a null unique value conflicts on the key', async () => {
      const out = await staticUpsert(() => IouNCoded.insert({ Id: 5, Code: null, Name: 'new' }, InsertBehaviour.InsertOrUpdate));

      expect(out.error).to.eq(undefined);
      expect(await rowsOf('iou_ncoded')).to.deep.eq([{ Id: 5, Code: null, Name: 'new' }]);
    });

    it('a row with several unique columns keeps the untargeted form, which sqlite refuses as before', async () => {
      const out = await staticUpsert(() => IouSlugged.insert({ Code: 'a', Slug: 's', Name: 'new' }, InsertBehaviour.InsertOrUpdate));

      expect(out.error).to.be.instanceOf(Error);
      expect(String(out.error)).to.match(/ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint/);
      expect(await rowsOf('iou_slugged')).to.deep.eq([{ Id: 1, Code: 'a', Slug: 's', Name: 'storedA' }]);
    });

    it('a model without a primary key and a row without its unique value inserts, as before', async () => {
      const out = await staticUpsert(() => IouNoKey.insert({ Name: 'n' }, InsertBehaviour.InsertOrUpdate));

      expect(out.error).to.eq(undefined);
      expect(await rowsOf('iou_nokey')).to.deep.eq([{ Code: null, Name: 'n' }]);
    });
  });
});
