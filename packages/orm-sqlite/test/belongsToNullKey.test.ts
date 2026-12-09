import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
// Relation as a value: the relation property's design:type is how the model constructs its list.
import { BelongsTo, Connection, HasManyToMany, InsertBehaviour, Model, ModelBase, Primary, QueryContext, Relation, Version } from '@spinajs/orm';
import type { SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('bnk_owner')
class BnkOwner extends ModelBase<BnkOwner> {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
@Model('bnk_owned')
class BnkOwned extends ModelBase<BnkOwned> {
  @Primary()
  public Id: number;

  public Name: string | null;

  public Note: string | null;

  public owner_id: number | null | undefined;

  @BelongsTo(BnkOwner, 'owner_id')
  public Owner: SingleRelation<BnkOwner>;
}

@Connection('sqlite')
@Model('bnk_versioned')
class BnkVersioned extends ModelBase<BnkVersioned> {
  @Primary()
  public Id: number;

  public owner_id: number | null;

  @Version()
  public Ver: number;

  @BelongsTo(BnkOwner, 'owner_id')
  public Owner: SingleRelation<BnkOwner>;
}

// owner_id INTEGER NULL DEFAULT 7
@Connection('sqlite')
@Model('bnk_def')
class BnkDefault extends ModelBase<BnkDefault> {
  @Primary()
  public Id: number;

  public Name: string;

  public owner_id: number | null | undefined;

  @BelongsTo(BnkOwner, 'owner_id')
  public Owner: SingleRelation<BnkOwner>;
}

// owner_id INTEGER NOT NULL DEFAULT 7
@Connection('sqlite')
@Model('bnk_nn')
class BnkNotNull extends ModelBase<BnkNotNull> {
  @Primary()
  public Id: number;

  public Name: string;

  public owner_id: number | null;

  @BelongsTo(BnkOwner, 'owner_id')
  public Owner: SingleRelation<BnkOwner>;
}

@Connection('sqlite')
@Model('bnk_member')
class BnkMember extends ModelBase<BnkMember> {
  @Primary()
  public Id: number;
}

// added_by_id INTEGER NULL DEFAULT 7
@Connection('sqlite')
@Model('bnk_link')
class BnkLink extends ModelBase<BnkLink> {
  @Primary()
  public Id: number;

  public group_id: number;

  public member_id: number;

  public added_by_id: number | null;

  @BelongsTo('BnkGroup', 'group_id', 'Id')
  public Group: SingleRelation<BnkGroup>;

  @BelongsTo(BnkMember, 'member_id', 'Id')
  public Member: SingleRelation<BnkMember>;

  @BelongsTo(BnkOwner, 'added_by_id')
  public AddedBy: SingleRelation<BnkOwner>;
}

@Connection('sqlite')
@Model('bnk_group')
class BnkGroup extends ModelBase<BnkGroup> {
  @Primary()
  public Id: number;

  @HasManyToMany(BnkLink, BnkMember, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'member_id', junctionModelSourcePk: 'group_id' })
  public Members: Relation<BnkMember, BnkGroup>;
}

async function run(sql: string): Promise<void> {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  await connection.executeOnDb(sql, [], QueryContext.Schema);
}

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

/** The statements other than SELECT that `fn` sends. */
async function writesOf(fn: () => PromiseLike<unknown>) {
  const capture = captureStatements();
  try {
    await fn();
    return writes(capture.statements);
  } finally {
    capture.restore();
  }
}

// The relation is never populated unless a test says so: `where().first()` and `new` leave `Owner.Value` undefined.
describe('sqlite @BelongsTo key set to null while its relation holds nothing', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE bnk_owner (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE bnk_owned (Id INTEGER PRIMARY KEY, Name TEXT NULL, Note TEXT NULL, owner_id INTEGER NULL)');
    await run('CREATE TABLE bnk_versioned (Id INTEGER PRIMARY KEY, owner_id INTEGER NULL, Ver INTEGER NOT NULL DEFAULT 1)');
    await run('CREATE TABLE bnk_def (Id INTEGER PRIMARY KEY, Name TEXT NULL, owner_id INTEGER NULL DEFAULT 7)');
    await run('CREATE TABLE bnk_nn (Id INTEGER PRIMARY KEY, Name TEXT NULL, owner_id INTEGER NOT NULL DEFAULT 7)');
    await run('CREATE TABLE bnk_member (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE bnk_group (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE bnk_link (Id INTEGER PRIMARY KEY, group_id INTEGER NOT NULL, member_id INTEGER NOT NULL, added_by_id INTEGER NULL DEFAULT 7)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['bnk_owner', 'bnk_owned', 'bnk_versioned', 'bnk_def', 'bnk_nn', 'bnk_member', 'bnk_group', 'bnk_link']) {
      await run(`DELETE FROM ${table}`);
    }
    await run('INSERT INTO bnk_owner VALUES (1), (2), (3)');
    await run("INSERT INTO bnk_owned VALUES (1, 'a', NULL, 3)");
    await run('INSERT INTO bnk_versioned VALUES (1, 3, 1)');
  });

  after(() => {
    DI.clearCache();
  });

  describe('an UPDATE writes the NULL', () => {
    it('U1: update() writes the key alone and leaves the model clean', async () => {
      const owned = await BnkOwned.where('Id', 1).first();
      owned.owner_id = null;

      expect(await writesOf(() => owned.update())).to.deep.eq([['UPDATE `bnk_owned` SET `owner_id` = ? WHERE `Id` = ?', [null, 1]]]);
      expect(await rows('bnk_owned')).to.deep.eq([{ Id: 1, Name: 'a', Note: null, owner_id: null }]);
      expect(owned.IsDirty).to.eq(false);
    });

    it('U2: update() writes the key together with another changed column', async () => {
      const owned = await BnkOwned.where('Id', 1).first();
      owned.owner_id = null;
      owned.Name = 'y';

      expect(await writesOf(() => owned.update())).to.deep.eq([['UPDATE `bnk_owned` SET `Name` = ?,`owner_id` = ? WHERE `Id` = ?', ['y', null, 1]]]);
      expect(await rows('bnk_owned')).to.deep.eq([{ Id: 1, Name: 'y', Note: null, owner_id: null }]);
    });

    it('U3: save() writes the key and counts the update', async () => {
      const owned = await BnkOwned.where('Id', 1).first();
      owned.owner_id = null;

      let updated = -1;
      expect(
        await writesOf(async () => {
          updated = (await owned.save()).Updated;
        }),
      ).to.deep.eq([['UPDATE `bnk_owned` SET `owner_id` = ? WHERE `Id` = ?', [null, 1]]]);
      expect(updated).to.eq(1);
      expect(await rows('bnk_owned')).to.deep.eq([{ Id: 1, Name: 'a', Note: null, owner_id: null }]);
    });

    it('U4: update() of an @Version model writes the key and moves the version', async () => {
      const versioned = await BnkVersioned.where('Id', 1).first();
      versioned.owner_id = null;

      expect(await writesOf(() => versioned.update())).to.deep.eq([['UPDATE `bnk_versioned` SET `owner_id` = ?,`Ver` = ? WHERE `Id` = ? AND `Ver` = ?', [null, 2, 1, 1]]]);
      expect(await rows('bnk_versioned')).to.deep.eq([{ Id: 1, owner_id: null, Ver: 2 }]);
    });

    it('U5: update() of a model built with new over an existing row writes the key', async () => {
      const owned = new BnkOwned({ Id: 1, Name: 'y', owner_id: null });

      // without a snapshot every column counts as changed; Note holds its model default, null
      expect(await writesOf(() => owned.update())).to.deep.eq([['UPDATE `bnk_owned` SET `Name` = ?,`Note` = ?,`owner_id` = ? WHERE `Id` = ?', ['y', null, null, 1]]]);
      expect(await rows('bnk_owned')).to.deep.eq([{ Id: 1, Name: 'y', Note: null, owner_id: null }]);
    });

    it('U6: insertOrUpdate() of a model built with new over an existing row writes the key', async () => {
      const owned = new BnkOwned({ Id: 1, Name: 'y', owner_id: null });

      expect(await writesOf(() => owned.insertOrUpdate())).to.deep.eq([['UPDATE `bnk_owned` SET `Name` = ?,`Note` = ?,`owner_id` = ? WHERE `Id` = ?', ['y', null, null, 1]]]);
      expect(await rows('bnk_owned')).to.deep.eq([{ Id: 1, Name: 'y', Note: null, owner_id: null }]);
    });
  });

  describe('what stays as it is', () => {
    it('U7: a key set to undefined is not written', async () => {
      const owned = await BnkOwned.where('Id', 1).first();
      owned.owner_id = undefined;
      owned.Name = 'y';

      expect(await writesOf(() => owned.update())).to.deep.eq([['UPDATE `bnk_owned` SET `Name` = ? WHERE `Id` = ?', ['y', 1]]]);
      expect(await rows('bnk_owned')).to.deep.eq([{ Id: 1, Name: 'y', Note: null, owner_id: 3 }]);
    });

    it('U8: a populated relation decides the key, so setting the column to null writes nothing', async () => {
      const owned = await BnkOwned.where('Id', 1).populate('Owner').first();
      owned.owner_id = null;
      owned.Name = 'y';

      expect(await writesOf(() => owned.update())).to.deep.eq([['UPDATE `bnk_owned` SET `Name` = ? WHERE `Id` = ?', ['y', 1]]]);
      expect(await rows('bnk_owned')).to.deep.eq([{ Id: 1, Name: 'y', Note: null, owner_id: 3 }]);
    });

    it('a key re-pointed to another row is written', async () => {
      const owned = await BnkOwned.where('Id', 1).first();
      owned.owner_id = 2;

      expect(await writesOf(() => owned.update())).to.deep.eq([['UPDATE `bnk_owned` SET `owner_id` = ? WHERE `Id` = ?', [2, 1]]]);
    });
  });

  describe('an INSERT writes the NULL the caller set, as for a plain column', () => {
    it('new M({ owner_id: null }).insert(), and the same after assigning null', async () => {
      const sql = 'INSERT INTO `bnk_def` (`Id`,`Name`,`owner_id`) VALUES (?,?,NULL)  RETURNING `Id`';
      expect(await writesOf(() => new BnkDefault({ Id: 1, Name: 'a', owner_id: null }).insert())).to.deep.eq([[sql, [1, 'a']]]);
      const assigned = new BnkDefault({ Id: 2, Name: 'b' });
      assigned.owner_id = null;
      expect(await writesOf(() => assigned.insert())).to.deep.eq([[sql, [2, 'b']]]);
      expect(await rows('bnk_def')).to.deep.eq([
        { Id: 1, Name: 'a', owner_id: null },
        { Id: 2, Name: 'b', owner_id: null },
      ]);
    });

    it('static insert(new M({ owner_id: null })) and save() of a new model', async () => {
      await BnkDefault.insert(new BnkDefault({ Id: 1, Name: 'a', owner_id: null }));
      await new BnkDefault({ Id: 2, Name: 'b', owner_id: null }).save();

      expect((await rows<{ owner_id: number | null }>('bnk_def')).map((r) => r.owner_id)).to.deep.eq([null, null]);
    });

    it('insert(InsertOrIgnore)', async () => {
      await new BnkDefault({ Id: 1, Name: 'a', owner_id: null }).insert(InsertBehaviour.InsertOrIgnore);

      expect((await rows<{ owner_id: number | null }>('bnk_def')).map((r) => r.owner_id)).to.deep.eq([null]);
    });

    it('insert(InsertOrUpdate) writes the NULL on the insert and on a conflict', async () => {
      expect(await writesOf(() => new BnkDefault({ Id: 1, Name: 'a', owner_id: null }).insert(InsertBehaviour.InsertOrUpdate))).to.deep.eq([
        ['INSERT INTO `bnk_def` (`Id`,`Name`,`owner_id`) VALUES (?,?,NULL) ON CONFLICT(`Id`) DO UPDATE SET `Name` = excluded.`Name`,`owner_id` = excluded.`owner_id` RETURNING *;', [1, 'a']],
      ]);
      await run('UPDATE bnk_def SET owner_id = 3 WHERE Id = 1');
      await new BnkDefault({ Id: 1, Name: 'b', owner_id: null }).insert(InsertBehaviour.InsertOrUpdate);

      expect(await rows('bnk_def')).to.deep.eq([{ Id: 1, Name: 'b', owner_id: null }]);
    });

    it('a junction row whose extra foreign key the caller set to null stores NULL, and one left unset gets the default', async () => {
      await run('INSERT INTO bnk_member VALUES (1), (2)');
      await run('INSERT INTO bnk_group VALUES (1)');
      const [first, second] = await BnkMember.all();
      const group = await BnkGroup.where('Id', 1).populate('Members').first();
      group.Members.add(first, { added_by_id: null });
      group.Members.add(second, {});

      await group.save();

      expect(await rows('bnk_link')).to.deep.eq([
        { Id: 1, group_id: 1, member_id: 1, added_by_id: null },
        { Id: 2, group_id: 1, member_id: 2, added_by_id: 7 },
      ]);
    });

    it('a bulk insert mixing a model with a null key and a row that sets it stores NULL in both', async () => {
      await BnkDefault.insert([new BnkDefault({ Id: 1, Name: 'a', owner_id: null }), { Id: 2, Name: 'b', owner_id: null }]);

      expect((await rows<{ owner_id: number | null }>('bnk_def')).map((r) => r.owner_id)).to.deep.eq([null, null]);
    });

    it('a NOT NULL key given null is refused, as a plain NOT NULL column is', async () => {
      const calls: Array<() => Promise<unknown>> = [
        () => new BnkNotNull({ Id: 1, Name: 'a', owner_id: null }).insert(),
        () => BnkNotNull.insert(new BnkNotNull({ Id: 1, Name: 'a', owner_id: null })),
        () => new BnkNotNull({ Id: 1, Name: 'a', owner_id: null }).save(),
        () => new BnkNotNull({ Id: 1, Name: 'a', owner_id: null }).insert(InsertBehaviour.InsertOrIgnore),
        () => new BnkNotNull({ Id: 1, Name: 'a', owner_id: null }).insert(InsertBehaviour.InsertOrUpdate),
      ];
      for (const call of calls) {
        await expect(call()).to.be.rejectedWith(InvalidArgument, 'value column owner_id cannot be null');
      }

      expect(await rows('bnk_nn')).to.deep.eq([]);
    });
  });

  describe('an INSERT leaves out a key the caller did not set to null', () => {
    it('an unset key gets the column default', async () => {
      await new BnkDefault({ Id: 1, Name: 'a' }).insert();
      await new BnkNotNull({ Id: 1, Name: 'a' }).insert();

      expect(await rows('bnk_def')).to.deep.eq([{ Id: 1, Name: 'a', owner_id: 7 }]);
      expect(await rows('bnk_nn')).to.deep.eq([{ Id: 1, Name: 'a', owner_id: 7 }]);
    });

    it('a key set to undefined is left out, so the column default applies', async () => {
      const owned = new BnkDefault({ Id: 1, Name: 'a' });
      owned.owner_id = undefined;

      expect(await writesOf(() => owned.insert())).to.deep.eq([['INSERT INTO `bnk_def` (`Id`,`Name`) VALUES (?,?)  RETURNING `Id`', [1, 'a']]]);
      expect(await rows('bnk_def')).to.deep.eq([{ Id: 1, Name: 'a', owner_id: 7 }]);
    });

    it('a null the constructor filled in from the column default is left out', async () => {
      expect(await writesOf(() => new BnkOwned({ Id: 2, Name: 'b' }).insert())).to.deep.eq([['INSERT INTO `bnk_owned` (`Id`,`Name`,`Note`) VALUES (?,?,NULL)  RETURNING `Id`', [2, 'b']]]);
    });
  });
});
