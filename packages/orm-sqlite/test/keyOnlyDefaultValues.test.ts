import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, InsertBehaviour, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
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
@Model('dv_counter')
class DvCounter extends ModelBase<DvCounter> {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
@Model('dv_named')
class DvNamed extends ModelBase<DvNamed> {
  @Primary()
  public Id: number;

  public Name: string;
}

async function run(sql: string): Promise<void> {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  await connection.executeOnDb(sql, [], QueryContext.Schema);
}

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

describe('sqlite insert of a model whose only column is a key the database generates', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE dv_counter (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE dv_named (Id INTEGER PRIMARY KEY, Name TEXT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await run('DELETE FROM dv_counter');
    await run('DELETE FROM dv_named');
  });

  after(() => {
    DI.clearCache();
  });

  it('insert() writes DEFAULT VALUES and reads the generated key back', async () => {
    const first = new DvCounter();
    const second = new DvCounter();

    expect(await writesOf(() => first.insert())).to.deep.eq([['INSERT INTO `dv_counter`  DEFAULT VALUES  RETURNING `Id`', []]]);
    await second.insert();

    expect([first.Id, second.Id]).to.deep.eq([1, 2]);
    expect(await rows('dv_counter')).to.deep.eq([{ Id: 1 }, { Id: 2 }]);
  });

  it('save() and the static insert() of such a model insert it', async () => {
    const saved = new DvCounter();
    await saved.save();
    await DvCounter.insert(new DvCounter());

    expect(saved.Id).to.eq(1);
    expect(await rows('dv_counter')).to.deep.eq([{ Id: 1 }, { Id: 2 }]);
  });

  it('a static insert of two such models is refused before anything is sent', async () => {
    const capture = captureStatements();
    try {
      await expect(DvCounter.insert([new DvCounter(), new DvCounter()])).to.be.rejectedWith(InvalidArgument, 'an insert of 2 rows of dv_counter, whose only column is a generated key, needs one statement per row: insert them one by one');
      expect(writes(capture.statements)).to.deep.eq([]);
    } finally {
      capture.restore();
    }
  });

  it('an upsert of such a model is refused before anything is sent', async () => {
    const capture = captureStatements();
    try {
      await expect(new DvCounter().insert(InsertBehaviour.InsertOrUpdate)).to.be.rejectedWith(InvalidArgument, 'invalid column count');
      expect(writes(capture.statements)).to.deep.eq([]);
    } finally {
      capture.restore();
    }
  });

  it('an insert without a column of a model with other columns is still refused', async () => {
    await expect(DvNamed.insert({})).to.be.rejectedWith(InvalidArgument, 'invalid column count');
    expect(await rows('dv_named')).to.deep.eq([]);
  });
});
