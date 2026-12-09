import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary, QueryContext, UpdatedAt, Version } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const UPDATED = '2020-01-02T00:00:00.000Z';
const CALLER = '2021-06-01T00:00:00.000Z';

@Connection('sqlite')
@Model('su_item')
class SuItem extends ModelBase<SuItem> {
  @Primary()
  public Id: number;

  public Name: string | null;

  @UpdatedAt()
  public UpdatedAt: DateTime;
}

@Connection('sqlite')
@Model('su_epoch')
class SuEpoch extends ModelBase<SuEpoch> {
  @Primary()
  public Id: number;

  public Name: string | null;

  @UpdatedAt()
  public UpdatedAt: DateTime;
}

@Connection('sqlite')
@Model('su_plain')
class SuPlain extends ModelBase<SuPlain> {
  @Primary()
  public Id: number;

  public Name: string | null;
}

@Connection('sqlite')
@Model('su_versioned')
class SuVersioned extends ModelBase<SuVersioned> {
  @Primary()
  public Id: number;

  public Name: string | null;

  @UpdatedAt()
  public UpdatedAt: DateTime;

  @Version()
  public Version: number;
}

interface IStored {
  Id: number;
  Name: string | null;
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

describe('sqlite Model.update(data): @UpdatedAt', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE su_item (Id INTEGER PRIMARY KEY, Name TEXT NULL, UpdatedAt TEXT NULL)');
    await run('CREATE TABLE su_plain (Id INTEGER PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE su_epoch (Id INTEGER PRIMARY KEY, Name TEXT NULL, UpdatedAt INTEGER NULL)');
    await run('CREATE TABLE su_versioned (Id INTEGER PRIMARY KEY, Name TEXT NULL, UpdatedAt TEXT NULL, Version INTEGER NOT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['su_item', 'su_plain', 'su_versioned', 'su_epoch']) {
      await run(`DELETE FROM ${table}`);
    }
    await run(`INSERT INTO su_item VALUES (1, 'a', '${UPDATED}'), (2, 'b', '${UPDATED}')`);
    await run("INSERT INTO su_plain VALUES (1, 'a')");
    await run("INSERT INTO su_epoch VALUES (1, 'a', 0)");
    await run(`INSERT INTO su_versioned VALUES (1, 'a', '${UPDATED}', 1)`);
  });

  after(() => {
    DI.clearCache();
  });

  it('stamps the matched rows and leaves the others', async () => {
    const before = Date.now();
    await SuItem.update({ Name: 'x' }).where('Id', 1);
    const after = Date.now();

    const [first, second] = await rows<IStored>('su_item');
    expect(first.Name).to.eq('x');
    expect(DateTime.fromISO(first.UpdatedAt!).toMillis()).to.be.within(before - 1000, after + 1000);
    expect(second).to.deep.eq({ Id: 2, Name: 'b', UpdatedAt: UPDATED });
  });

  it('writes the stamp through the column converter (unix seconds in a numeric column)', async () => {
    const before = Math.floor(Date.now() / 1000);
    await SuEpoch.update({ Name: 'x' }).where('Id', 1);
    const after = Math.ceil(Date.now() / 1000);

    const [row] = await rows<{ UpdatedAt: unknown }>('su_epoch');
    expect(row.UpdatedAt).to.be.a('number').within(before - 1, after + 1);
  });

  it('keeps an update time the caller writes', async () => {
    await SuItem.update({ Name: 'x', UpdatedAt: DateTime.fromISO(CALLER, { zone: 'utc' }) }).where('Id', 1);

    const [first] = await rows<IStored>('su_item');
    expect(first.UpdatedAt).to.eq(CALLER);
  });

  it('an update that sets no column is still refused, not turned into a stamp', async () => {
    await expect(SuItem.update({}).where('Id', 1)).to.be.rejectedWith('sets no column');
    expect((await rows<IStored>('su_item'))[0].UpdatedAt).to.eq(UPDATED);
  });

  it('data with only undefined values is refused, not turned into a stamp', async () => {
    await expect(SuItem.update({ Name: undefined }).where('Id', 1)).to.be.rejectedWith('sets no column');
    expect((await rows<IStored>('su_item'))[0].UpdatedAt).to.eq(UPDATED);
  });

  it('a model without @UpdatedAt sets only the columns of data', async () => {
    const sent = await sqlOf(() => SuPlain.update({ Name: 'x' }).where('Id', 1));

    expect(sent).to.deep.eq(['UPDATE `su_plain` SET `Name` = ? WHERE `Id` = ?']);
  });

  it('a @Version model gets the stamp beside the version increment', async () => {
    const sent = await sqlOf(() => SuVersioned.update({ Name: 'x' }).where('Id', 1));

    expect(sent).to.have.length(1);
    expect(sent[0]).to.contain('`UpdatedAt` = ?');
    expect(sent[0]).to.contain('`Version` = `Version` + ?');
    const [row] = await rows<IStored & { Version: number }>('su_versioned');
    expect(row.Version).to.eq(2);
    expect(row.UpdatedAt).to.not.eq(UPDATED);
  });
});
