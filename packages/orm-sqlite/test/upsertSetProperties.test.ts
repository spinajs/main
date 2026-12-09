import { DI } from '@spinajs/di';
import { BelongsTo, Connection, InsertBehaviour, Model, ModelBase, Primary, QueryContext, SoftDelete } from '@spinajs/orm';
import type { SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('usp_owner')
class UspOwner extends ModelBase<UspOwner> {
  @Primary()
  public Id: number;
}

// Note DEFAULT 'd', Rank DEFAULT 7, owner_id DEFAULT 7
@Connection('sqlite')
@Model('usp_item')
class UspItem extends ModelBase<UspItem> {
  @Primary()
  public Id: number;

  public Name: string | null;

  public Note: string | null;

  public Rank: number | null;

  public owner_id: number | null;

  @BelongsTo(UspOwner, 'owner_id')
  public Owner: SingleRelation<UspOwner>;
}

// Email UNIQUE: the static insert() conflicts on unique columns only
@Connection('sqlite')
@Model('usp_uniq')
class UspUnique extends ModelBase<UspUnique> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string | null;

  public Note: string | null;
}

@Connection('sqlite')
@Model('usp_soft')
class UspSoft extends ModelBase<UspSoft> {
  @Primary()
  public Id: number;

  public Name: string | null;

  public Note: string | null;

  @SoftDelete()
  public DeletedAt: DateTime;
}

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

const run = (sql: string) => connection().executeOnDb(sql, [], QueryContext.Schema);

async function sqlOf(fn: () => PromiseLike<unknown>): Promise<string[]> {
  const capture = captureStatements();
  try {
    await fn();
    return capture.statements.filter((s) => s.context !== QueryContext.Select).map((s) => s.expression);
  } finally {
    capture.restore();
  }
}

// Every stored value differs from its column default, so a default written on a conflict is seen.
describe('sqlite upsert: the conflict clause updates only the columns the caller set', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE usp_owner (Id INTEGER PRIMARY KEY)');
    await run("CREATE TABLE usp_item (Id INTEGER PRIMARY KEY, Name TEXT NULL, Note TEXT NULL DEFAULT 'd', Rank INTEGER NULL DEFAULT 7, owner_id INTEGER NULL DEFAULT 7)");
    await run("CREATE TABLE usp_uniq (Id INTEGER PRIMARY KEY, Email TEXT NOT NULL UNIQUE, Name TEXT NULL, Note TEXT NULL DEFAULT 'd')");
    await run("CREATE TABLE usp_soft (Id INTEGER PRIMARY KEY, Name TEXT NULL, Note TEXT NULL DEFAULT 'd', DeletedAt TEXT NULL)");
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['usp_owner', 'usp_item', 'usp_uniq', 'usp_soft']) {
      await run(`DELETE FROM ${table}`);
    }
    await run('INSERT INTO usp_owner VALUES (1), (2), (3), (7)');
    await run("INSERT INTO usp_item VALUES (1, 'x', 'n', 3, 3)");
    await run("INSERT INTO usp_uniq VALUES (1, 'e', 'x', 'n')");
    await run("INSERT INTO usp_soft VALUES (1, 'x', 'n', '2020-01-03T00:00:00.000Z')");
  });

  after(() => {
    DI.clearCache();
  });

  describe('a column the constructor filled from its default keeps its stored value', () => {
    it('an instance upsert writes only the properties given to the constructor', async () => {
      const sent = await sqlOf(() => new UspItem({ Id: 1, Name: 'y' }).insert(InsertBehaviour.InsertOrUpdate));

      expect(sent).to.deep.eq(["INSERT INTO `usp_item` (`Id`,`Name`,`Note`,`Rank`,`owner_id`) VALUES (?,?,?,?,?) ON CONFLICT(`Id`) DO UPDATE SET `Name` = excluded.`Name` RETURNING *;"]);
      expect(await rows('usp_item')).to.deep.eq([{ Id: 1, Name: 'y', Note: 'n', Rank: 3, owner_id: 3 }]);
    });

    it('a static insert of such an instance does the same', async () => {
      await UspUnique.insert(new UspUnique({ Email: 'e', Name: 'y' }), InsertBehaviour.InsertOrUpdate);

      expect(await rows('usp_uniq')).to.deep.eq([{ Id: 1, Email: 'e', Name: 'y', Note: 'n' }]);
    });

    it('an instance that sets nothing but its key leaves the row as it is', async () => {
      const sent = await sqlOf(() => new UspItem({ Id: 1 }).insert(InsertBehaviour.InsertOrUpdate));

      expect(sent).to.deep.eq(['INSERT INTO `usp_item` (`Id`,`Name`,`Note`,`Rank`,`owner_id`) VALUES (?,NULL,?,?,?) ON CONFLICT(`Id`) DO NOTHING RETURNING *;']);
      expect(await rows('usp_item')).to.deep.eq([{ Id: 1, Name: 'x', Note: 'n', Rank: 3, owner_id: 3 }]);
    });

    // a partial DTO carries its unset fields as undefined
    it('a property given as undefined keeps the stored value', async () => {
      await new UspItem({ Id: 1, Name: 'y', Note: undefined }).insert(InsertBehaviour.InsertOrUpdate);

      expect(await rows('usp_item')).to.deep.eq([{ Id: 1, Name: 'y', Note: 'n', Rank: 3, owner_id: 3 }]);
    });
  });

  describe('a property the caller set is written', () => {
    it('an assignment after construction', async () => {
      const item = new UspItem({ Id: 1, Name: 'y' });
      item.Note = 'z';
      await item.insert(InsertBehaviour.InsertOrUpdate);

      expect(await rows('usp_item')).to.deep.eq([{ Id: 1, Name: 'y', Note: 'z', Rank: 3, owner_id: 3 }]);
    });

    it('a value given to the constructor that equals the default', async () => {
      await new UspItem({ Id: 1, Name: 'y', Note: 'd', Rank: null }).insert(InsertBehaviour.InsertOrUpdate);

      expect(await rows('usp_item')).to.deep.eq([{ Id: 1, Name: 'y', Note: 'd', Rank: null, owner_id: 3 }]);
    });

    it('a value given to hydrate() after construction', async () => {
      const item = new UspItem({ Id: 1 });
      item.hydrate({ Rank: 7 });
      await item.insert(InsertBehaviour.InsertOrUpdate);

      expect(await rows('usp_item')).to.deep.eq([{ Id: 1, Name: 'x', Note: 'n', Rank: 7, owner_id: 3 }]);
    });

    // attach() writes the column too, so only a target whose key equals the default leaves the column as filled
    it('a foreign key set through its relation to the value of its default', async () => {
      const owner = new UspOwner({ Id: 7 });
      const item = new UspItem({ Id: 1, Name: 'y' });
      item.Owner.attach(owner);
      await item.insert(InsertBehaviour.InsertOrUpdate);

      expect(await rows('usp_item')).to.deep.eq([{ Id: 1, Name: 'y', Note: 'n', Rank: 3, owner_id: 7 }]);
    });
  });

  describe('what stays as it is', () => {
    it('a new row gets the defaults through VALUES', async () => {
      await new UspItem({ Id: 2, Name: 'y' }).insert(InsertBehaviour.InsertOrUpdate);

      expect((await rows('usp_item')).filter((r: { Id: number }) => r.Id === 2)).to.deep.eq([{ Id: 2, Name: 'y', Note: 'd', Rank: 7, owner_id: 7 }]);
    });

    it('a model loaded from the database writes every column it loaded', async () => {
      const item = await UspItem.where('Id', 1).first();
      item.Name = 'y';
      await run("UPDATE usp_item SET Note = 'changed elsewhere' WHERE Id = 1");

      await item.insert(InsertBehaviour.InsertOrUpdate);

      expect(await rows('usp_item')).to.deep.eq([{ Id: 1, Name: 'y', Note: 'n', Rank: 3, owner_id: 3 }]);
    });

    it('a clone writes the columns it copied', async () => {
      await run("INSERT INTO usp_uniq VALUES (2, 'f', 'z', 'd')");
      const copy = (await UspUnique.where('Id', 2).first()).clone();
      copy.Email = 'e';
      await copy.insert(InsertBehaviour.InsertOrUpdate);

      expect((await rows('usp_uniq')).find((r: { Id: number }) => r.Id === 1)).to.deep.eq({ Id: 1, Email: 'e', Name: 'z', Note: 'd' });
    });

    it('a refreshed model writes every column it loaded', async () => {
      await run("UPDATE usp_item SET Note = 'd' WHERE Id = 1");
      const item = new UspItem({ Id: 1 });
      await item.refresh();
      await run("UPDATE usp_item SET Note = 'elsewhere' WHERE Id = 1");
      await item.insert(InsertBehaviour.InsertOrUpdate);

      expect((await rows<{ Note: string }>('usp_item'))[0].Note).to.eq('d');
    });

    it('an upsert over a soft-deleted row still un-deletes it', async () => {
      await new UspSoft({ Id: 1, Name: 'y' }).insert(InsertBehaviour.InsertOrUpdate);

      expect(await rows('usp_soft')).to.deep.eq([{ Id: 1, Name: 'y', Note: 'n', DeletedAt: null }]);
    });
  });
});
