import { DI } from '@spinajs/di';
import { Connection, InsertBehaviour, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('uel_key')
class UelKey extends ModelBase<UelKey> {
  @Primary()
  public Id: number;
}

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

async function sent<T>(fn: () => PromiseLike<T>): Promise<{ result: T; statements: unknown[][] }> {
  const capture = captureStatements();
  try {
    const result = await fn();
    return { result, statements: writes(capture.statements) };
  } finally {
    capture.restore();
  }
}

// The reference for the other dialects: an empty update list does nothing on a conflict of the upsert's own key.
describe('sqlite upsert with an empty update list', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await connection().executeOnDb('CREATE TABLE uel_row (Id INTEGER PRIMARY KEY, Name TEXT NULL)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE uel_key (Id INTEGER PRIMARY KEY)', [], QueryContext.Schema);
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await connection().executeOnDb('DELETE FROM uel_row', [], QueryContext.Delete);
    await connection().executeOnDb('DELETE FROM uel_key', [], QueryContext.Delete);
    await connection().executeOnDb("INSERT INTO uel_row VALUES (1, 'x')", [], QueryContext.Insert);
    await connection().executeOnDb('INSERT INTO uel_key VALUES (1)', [], QueryContext.Insert);
  });

  after(() => {
    DI.clearCache();
  });

  it('on a conflicting row: DO NOTHING, no error, the stored row unchanged, no row returned', async () => {
    const out = await sent(() => connection().insert().into('uel_row').values({ Id: 1, Name: 'a' }).onDuplicate('Id').update([]));

    expect(out.statements).to.deep.eq([['INSERT INTO `uel_row` (`Id`,`Name`) VALUES (?,?) ON CONFLICT(`Id`) DO NOTHING RETURNING *;', [1, 'a']]]);
    expect(out.result).to.deep.eq([]);
    expect(await rows('uel_row')).to.deep.eq([{ Id: 1, Name: 'x' }]);
  });

  it('on a new row: inserted and returned', async () => {
    const out = await sent(() => connection().insert().into('uel_row').values({ Id: 2, Name: 'b' }).onDuplicate('Id').update([]));

    expect(out.result).to.deep.eq([{ Id: 2, Name: 'b' }]);
    expect(await rows('uel_row')).to.deep.eq([
      { Id: 1, Name: 'x' },
      { Id: 2, Name: 'b' },
    ]);
  });

  it('insert(InsertOrUpdate) of a model with only a key column over a live row changes nothing', async () => {
    const out = await sent(() => new UelKey({ Id: 1 }).insert(InsertBehaviour.InsertOrUpdate));

    expect(out.statements).to.deep.eq([['INSERT INTO `uel_key` (`Id`) VALUES (?) ON CONFLICT(`Id`) DO NOTHING RETURNING *;', [1]]]);
    expect(await rows('uel_key')).to.deep.eq([{ Id: 1 }]);
  });
});
