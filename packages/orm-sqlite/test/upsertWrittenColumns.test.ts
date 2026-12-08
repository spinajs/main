import { DI } from '@spinajs/di';
import { BelongsTo, Connection, InsertBehaviour, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
import type { SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('uwc_owner')
class UwcOwner extends ModelBase<UwcOwner> {
  @Primary()
  public Id: number;
}

// Note DEFAULT 'd', owner_id DEFAULT 7
@Connection('sqlite')
@Model('uwc_owned')
class UwcOwned extends ModelBase<UwcOwned> {
  @Primary()
  public Id: number;

  public Name: string | null;

  public Note: string | null;

  public owner_id: number | null;

  @BelongsTo(UwcOwner, 'owner_id')
  public Owner: SingleRelation<UwcOwner>;
}

// Email UNIQUE, owner_id DEFAULT 7
@Connection('sqlite')
@Model('uwc_uniq')
class UwcUnique extends ModelBase<UwcUnique> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string | null;

  public owner_id: number | null;

  @BelongsTo(UwcOwner, 'owner_id')
  public Owner: SingleRelation<UwcOwner>;
}

// only a key and a foreign key, owner_id DEFAULT 7
@Connection('sqlite')
@Model('uwc_keyfk')
class UwcKeyFk extends ModelBase<UwcKeyFk> {
  @Primary()
  public Id: number;

  public owner_id: number | null;

  @BelongsTo(UwcOwner, 'owner_id')
  public Owner: SingleRelation<UwcOwner>;
}

// a generated key, Email UNIQUE, owner_id DEFAULT 7
@Connection('sqlite')
@Model('uwc_email')
class UwcEmail extends ModelBase<UwcEmail> {
  @Primary()
  public Id: number;

  public Email: string;

  public owner_id: number | null;

  @BelongsTo(UwcOwner, 'owner_id')
  public Owner: SingleRelation<UwcOwner>;
}

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

const run = (sql: string) => connection().executeOnDb(sql, [], QueryContext.Schema);

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

async function writesOf(fn: () => PromiseLike<unknown>) {
  const capture = captureStatements();
  try {
    await fn();
    return writes(capture.statements);
  } finally {
    capture.restore();
  }
}

// Every stored row differs from the column defaults, so a conflict clause that writes a default is seen.
describe('sqlite upsert: the conflict clause updates only the columns the insert writes', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE uwc_owner (Id INTEGER PRIMARY KEY)');
    await run("CREATE TABLE uwc_owned (Id INTEGER PRIMARY KEY, Name TEXT NULL, Note TEXT NULL DEFAULT 'd', owner_id INTEGER NULL DEFAULT 7)");
    await run('CREATE TABLE uwc_uniq (Id INTEGER PRIMARY KEY, Email TEXT NOT NULL UNIQUE, Name TEXT NULL, owner_id INTEGER NULL DEFAULT 7)');
    await run('CREATE TABLE uwc_keyfk (Id INTEGER PRIMARY KEY, owner_id INTEGER NULL DEFAULT 7)');
    await run('CREATE TABLE uwc_email (Id INTEGER PRIMARY KEY AUTOINCREMENT, Email TEXT NOT NULL UNIQUE, owner_id INTEGER NULL DEFAULT 7)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['uwc_owner', 'uwc_owned', 'uwc_uniq', 'uwc_keyfk', 'uwc_email']) {
      await run(`DELETE FROM ${table}`);
    }
    await run('INSERT INTO uwc_owner VALUES (1), (2), (3)');
    await run("INSERT INTO uwc_owned VALUES (1, 'x', 'n', 3)");
    await run("INSERT INTO uwc_uniq VALUES (1, 'e', 'x', 3)");
    await run('INSERT INTO uwc_keyfk VALUES (1, 3)');
    await run("INSERT INTO uwc_email VALUES (5, 'e', 3)");
  });

  after(() => {
    DI.clearCache();
  });

  describe('a column the insert leaves out keeps its stored value', () => {
    it('S1: an instance whose foreign key is undefined with its relation unset keeps the stored key', async () => {
      const owned = new UwcOwned({ Id: 1, Name: 'a', Note: 'z' });
      Reflect.set(owned, 'owner_id', undefined);

      const sent = await writesOf(() => owned.insert(InsertBehaviour.InsertOrUpdate));

      expect(sent).to.deep.eq([['INSERT INTO `uwc_owned` (`Id`,`Name`,`Note`) VALUES (?,?,?) ON CONFLICT(`Id`) DO UPDATE SET `Name` = excluded.`Name`,`Note` = excluded.`Note` RETURNING *;', [1, 'a', 'z']]]);
      expect(await rows('uwc_owned')).to.deep.eq([{ Id: 1, Name: 'a', Note: 'z', owner_id: 3 }]);
    });

    it('S10: a static insert of such an instance keeps the stored key', async () => {
      const unique = new UwcUnique({ Email: 'e', Name: 'a' });
      Reflect.set(unique, 'owner_id', undefined);

      await UwcUnique.insert(unique, InsertBehaviour.InsertOrUpdate);

      expect(await rows('uwc_uniq')).to.deep.eq([{ Id: 1, Email: 'e', Name: 'a', owner_id: 3 }]);
    });

    it('S6: a static object insert with an undefined property keeps the stored value, and writes the null it was given', async () => {
      const sent = await writesOf(() => UwcUnique.insert({ Email: 'e', owner_id: null }, InsertBehaviour.InsertOrUpdate));

      expect(sent).to.deep.eq([['INSERT INTO `uwc_uniq` (`Email`,`owner_id`) VALUES (?,NULL) ON CONFLICT(`Email`) DO UPDATE SET `Email` = excluded.`Email`,`owner_id` = excluded.`owner_id` RETURNING *;', ['e']]]);
      expect(await rows('uwc_uniq')).to.deep.eq([{ Id: 1, Email: 'e', Name: 'x', owner_id: null }]);
    });

    it('S9: an instance that writes no column but its key does nothing on conflict', async () => {
      const keyed = new UwcKeyFk({ Id: 1 });
      Reflect.set(keyed, 'owner_id', undefined);

      const sent = await writesOf(() => keyed.insert(InsertBehaviour.InsertOrUpdate));

      expect(sent).to.deep.eq([['INSERT INTO `uwc_keyfk` (`Id`) VALUES (?) ON CONFLICT(`Id`) DO NOTHING RETURNING *;', [1]]]);
      expect(await rows('uwc_keyfk')).to.deep.eq([{ Id: 1, owner_id: 3 }]);
    });
  });

  it('an instance with no key that hits a unique conflict keeps the conflict column in the list and gets the key of the row', async () => {
    const email = new UwcEmail({ Email: 'e' });
    Reflect.set(email, 'owner_id', undefined);

    const sent = await writesOf(() => email.insert(InsertBehaviour.InsertOrUpdate));

    expect(sent).to.deep.eq([['INSERT INTO `uwc_email` (`Email`) VALUES (?) ON CONFLICT(`Email`) DO UPDATE SET `Email` = excluded.`Email` RETURNING *;', ['e']]]);
    expect(email.Id).to.eq(5);

    email.owner_id = 2;
    expect(await writesOf(() => email.update())).to.deep.eq([['UPDATE `uwc_email` SET `owner_id` = ? WHERE `Id` = ?', [2, 5]]]);
    expect(await rows('uwc_email')).to.deep.eq([{ Id: 5, Email: 'e', owner_id: 2 }]);
  });

  describe('what stays as it is', () => {
    it('an instance that sets every column updates every column', async () => {
      const sent = await writesOf(() => new UwcOwned({ Id: 1, Name: 'a', Note: 'z', owner_id: 2 }).insert(InsertBehaviour.InsertOrUpdate));

      expect(sent).to.deep.eq([['INSERT INTO `uwc_owned` (`Id`,`Name`,`Note`,`owner_id`) VALUES (?,?,?,?) ON CONFLICT(`Id`) DO UPDATE SET `Name` = excluded.`Name`,`Note` = excluded.`Note`,`owner_id` = excluded.`owner_id` RETURNING *;', [1, 'a', 'z', 2]]]);
      expect(await rows('uwc_owned')).to.deep.eq([{ Id: 1, Name: 'a', Note: 'z', owner_id: 2 }]);
    });

    it("a caller's explicit update list is used as given", async () => {
      const query = connection().insert().into('uwc_owned').values({ Id: 1, Name: 'a' });
      query.onDuplicate('Id').update(['Name', 'Note']);

      expect(await writesOf(() => query)).to.deep.eq([['INSERT INTO `uwc_owned` (`Id`,`Name`) VALUES (?,?) ON CONFLICT(`Id`) DO UPDATE SET `Name` = excluded.`Name`,`Note` = excluded.`Note` RETURNING *;', [1, 'a']]]);
    });

    it('insert(InsertOrIgnore) and a plain insert', async () => {
      const ignored = new UwcOwned({ Id: 1, Name: 'a', Note: 'z' });
      const plain = new UwcOwned({ Id: 2, Name: 'b', Note: 'z' });
      Reflect.set(ignored, 'owner_id', undefined);
      Reflect.set(plain, 'owner_id', undefined);

      expect(await writesOf(() => ignored.insert(InsertBehaviour.InsertOrIgnore))).to.deep.eq([['INSERT OR IGNORE INTO `uwc_owned` (`Id`,`Name`,`Note`) VALUES (?,?,?)  RETURNING `Id`', [1, 'a', 'z']]]);
      expect(await writesOf(() => plain.insert())).to.deep.eq([['INSERT INTO `uwc_owned` (`Id`,`Name`,`Note`) VALUES (?,?,?)  RETURNING `Id`', [2, 'b', 'z']]]);
    });
  });
});
