import { DI } from '@spinajs/di';
import { Connection, CreatedAt, InsertBehaviour, Model, ModelBase, Primary, QueryContext, SoftDelete, UpdatedAt } from '@spinajs/orm';
import * as chai from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';

const expect = chai.expect;

const CREATED = '2020-01-01T00:00:00.000Z';
const UPDATED = '2020-01-02T00:00:00.000Z';
const DELETED = '2020-01-03T00:00:00.000Z';

// Email UNIQUE: the static insert() conflicts on unique columns only
@Connection('sqlite')
@Model('ts_item')
class TsItem extends ModelBase<TsItem> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string | null;

  @CreatedAt()
  public CreatedAt: DateTime;

  @UpdatedAt()
  public UpdatedAt: DateTime;
}

@Connection('sqlite')
@Model('ts_stamp')
class TsStamp extends ModelBase<TsStamp> {
  @Primary()
  public Id: number;

  @CreatedAt()
  public CreatedAt: DateTime;

  @UpdatedAt()
  public UpdatedAt: DateTime;
}

@Connection('sqlite')
@Model('ts_int')
class TsInt extends ModelBase<TsInt> {
  @Primary()
  public Id: number;

  public Name: string | null;

  @UpdatedAt()
  public UpdatedAt: DateTime;
}

@Connection('sqlite')
@Model('ts_created')
class TsCreated extends ModelBase<TsCreated> {
  @Primary()
  public Id: number;

  public Name: string | null;

  @CreatedAt()
  public CreatedAt: DateTime;
}

@Connection('sqlite')
@Model('ts_soft')
class TsSoft extends ModelBase<TsSoft> {
  @Primary()
  public Id: number;

  public Name: string | null;

  @SoftDelete()
  public DeletedAt: DateTime;
}

interface IStoredItem {
  Id: number;
  Email: string;
  Name: string | null;
  CreatedAt: string | null;
  UpdatedAt: string | null;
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

async function storedItem(): Promise<IStoredItem> {
  const [row] = await rows<IStoredItem>('ts_item');
  return row;
}

/** Runs `fn` and returns a check that a stored time was taken while it ran. */
async function during(fn: () => PromiseLike<unknown>) {
  const before = Date.now();
  await fn();
  const after = Date.now();

  return (stored: string | null) => {
    expect(stored, 'stored time').to.be.a('string');
    expect(DateTime.fromISO(stored!).toMillis()).to.be.within(before - 1000, after + 1000);
  };
}

describe('sqlite upsert: a conflict keeps @CreatedAt and stamps @UpdatedAt', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE ts_item (Id INTEGER PRIMARY KEY, Email TEXT NOT NULL UNIQUE, Name TEXT NULL, CreatedAt TEXT NULL, UpdatedAt TEXT NULL)');
    await run('CREATE TABLE ts_stamp (Id INTEGER PRIMARY KEY, CreatedAt TEXT NULL, UpdatedAt TEXT NULL)');
    await run('CREATE TABLE ts_soft (Id INTEGER PRIMARY KEY, Name TEXT NULL, DeletedAt TEXT NULL)');
    await run('CREATE TABLE ts_int (Id INTEGER PRIMARY KEY, Name TEXT NULL, UpdatedAt INTEGER NULL)');
    await run('CREATE TABLE ts_created (Id INTEGER PRIMARY KEY, Name TEXT NULL, CreatedAt TEXT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['ts_item', 'ts_stamp', 'ts_soft', 'ts_int', 'ts_created']) {
      await run(`DELETE FROM ${table}`);
    }
    await run(`INSERT INTO ts_item VALUES (1, 'e', 'x', '${CREATED}', '${UPDATED}')`);
    await run(`INSERT INTO ts_stamp VALUES (1, '${CREATED}', '${UPDATED}')`);
    await run(`INSERT INTO ts_soft VALUES (1, 'x', '${DELETED}')`);
    await run("INSERT INTO ts_int VALUES (1, 'x', 1577923200)");
    await run(`INSERT INTO ts_created VALUES (1, 'x', '${CREATED}')`);
  });

  after(() => {
    DI.clearCache();
  });

  it('an instance upsert keeps the stored creation time and stamps the update time', async () => {
    const takenDuring = await during(() => new TsItem({ Id: 1, Email: 'e', Name: 'y' }).insert(InsertBehaviour.InsertOrUpdate));

    const stored = await storedItem();
    expect(stored.Name).to.eq('y');
    expect(stored.CreatedAt).to.eq(CREATED);
    takenDuring(stored.UpdatedAt);
  });

  it('the conflict clause leaves @CreatedAt out and binds @UpdatedAt as update() writes it', async () => {
    const capture = captureStatements();
    try {
      await new TsItem({ Id: 1, Email: 'e', Name: 'y' }).insert(InsertBehaviour.InsertOrUpdate);
    } finally {
      capture.restore();
    }

    const sent = capture.statements.filter((s) => s.context !== QueryContext.Select);
    expect(sent).to.have.length(1);
    expect(sent[0].expression).to.contain('DO UPDATE SET `Email` = excluded.`Email`,`Name` = excluded.`Name`,`UpdatedAt` = ? RETURNING *;');
    expect(DateTime.fromISO(String(sent[0].bindings.at(-1))).isValid).to.eq(true);
  });

  it('an INTEGER @UpdatedAt column gets the integer update() writes', async () => {
    const before = DateTime.utc().toUnixInteger();
    await new TsInt({ Id: 1, Name: 'y' }).insert(InsertBehaviour.InsertOrUpdate);

    const [row] = (await connection().executeOnDb('SELECT typeof(UpdatedAt) AS t, UpdatedAt FROM ts_int', [], QueryContext.Select)) as Array<{ t: string; UpdatedAt: number }>;
    expect(row.t).to.eq('integer');
    expect(row.UpdatedAt).to.be.within(before - 1, DateTime.utc().toUnixInteger() + 1);
  });

  it('a model with @CreatedAt only keeps it and stamps nothing', async () => {
    const sent = await sqlOf(() => new TsCreated({ Id: 1, Name: 'y' }).insert(InsertBehaviour.InsertOrUpdate));

    expect(sent[0]).to.contain('DO UPDATE SET `Name` = excluded.`Name` RETURNING *;');
    expect(await rows('ts_created')).to.deep.eq([{ Id: 1, Name: 'y', CreatedAt: CREATED }]);
  });

  it('a static insert of an instance keeps the stored creation time and stamps the update time', async () => {
    const takenDuring = await during(() => TsItem.insert(new TsItem({ Email: 'e', Name: 'y' }), InsertBehaviour.InsertOrUpdate));

    const stored = await storedItem();
    expect(stored.Name).to.eq('y');
    expect(stored.CreatedAt).to.eq(CREATED);
    takenDuring(stored.UpdatedAt);
  });

  it('a static insert of an object that carries a creation time keeps the stored one', async () => {
    const takenDuring = await during(() => TsItem.insert({ Email: 'e', Name: 'y', CreatedAt: DateTime.utc() }, InsertBehaviour.InsertOrUpdate));

    const stored = await storedItem();
    expect(stored.Name).to.eq('y');
    expect(stored.CreatedAt).to.eq(CREATED);
    takenDuring(stored.UpdatedAt);
  });

  it('an instance that writes nothing but its key and timestamps does nothing on conflict', async () => {
    const sent = await sqlOf(() => new TsStamp({ Id: 1 }).insert(InsertBehaviour.InsertOrUpdate));

    expect(sent).to.deep.eq(['INSERT INTO `ts_stamp` (`Id`,`CreatedAt`,`UpdatedAt`) VALUES (?,?,NULL) ON CONFLICT(`Id`) DO NOTHING RETURNING *;']);
    expect(await rows('ts_stamp')).to.deep.eq([{ Id: 1, CreatedAt: CREATED, UpdatedAt: UPDATED }]);
  });

  describe('what stays as it is', () => {
    it('a new row gets its creation time and no update time', async () => {
      const before = Date.now();
      await new TsItem({ Id: 2, Email: 'f', Name: 'n' }).insert(InsertBehaviour.InsertOrUpdate);

      const [row] = (await rows<IStoredItem>('ts_item')).filter((r) => r.Id === 2);
      expect(row.UpdatedAt).to.eq(null);
      expect(DateTime.fromISO(row.CreatedAt!).toMillis()).to.be.within(before - 1000, Date.now() + 1000);
    });

    it('an upsert over a soft-deleted row un-deletes it: the model says DeletedAt is null', async () => {
      await new TsSoft({ Id: 1, Name: 'y' }).insert(InsertBehaviour.InsertOrUpdate);

      expect(await rows('ts_soft')).to.deep.eq([{ Id: 1, Name: 'y', DeletedAt: null }]);
    });
  });
});
