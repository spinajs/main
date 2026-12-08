import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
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
@Model('dkz_single')
class DkzSingle extends ModelBase<DkzSingle> {
  @Primary({ generated: 'assigned' })
  public Id: number | null | undefined;

  public Name: string;
}

@Connection('sqlite')
@Model('dkz_text')
class DkzText extends ModelBase<DkzText> {
  @Primary({ generated: 'assigned' })
  public Id: string | null;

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

async function attempt(fn: () => PromiseLike<unknown>) {
  const capture = captureStatements();
  try {
    return { result: await fn(), error: undefined, writes: writes(capture.statements) };
  } catch (error) {
    return { result: undefined, error, writes: writes(capture.statements) };
  } finally {
    capture.restore();
  }
}

describe('sqlite: destroy() takes a key of 0 or an empty text as a key', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE dkz_single (Id INTEGER PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE dkz_text (Id TEXT PRIMARY KEY, Name TEXT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await run('DELETE FROM dkz_single');
    await run('DELETE FROM dkz_text');
    await run("INSERT INTO dkz_single VALUES (0, 'zero'), (1, 'one')");
    await run("INSERT INTO dkz_text VALUES ('', 'empty'), ('a', 'a')");
  });

  after(() => {
    DI.clearCache();
  });

  it('deletes the row keyed 0', async () => {
    const out = await attempt(() => new DkzSingle({ Id: 0, Name: 'zero' }).destroy());

    expect(out.error).to.eq(undefined);
    expect(out.writes).to.deep.eq([['DELETE FROM `dkz_single` WHERE `Id` IN (?)', [0]]]);
    expect(await rows('dkz_single')).to.deep.eq([{ Id: 1, Name: 'one' }]);
  });

  it('deletes the row keyed by an empty text', async () => {
    const out = await attempt(() => new DkzText({ Id: '', Name: 'empty' }).destroy());

    expect(out.error).to.eq(undefined);
    expect(out.writes).to.deep.eq([['DELETE FROM `dkz_text` WHERE `Id` IN (?)', ['']]]);
    expect(await rows('dkz_text')).to.deep.eq([{ Id: 'a', Name: 'a' }]);
  });

  it('a model whose key is null resolves without a statement and keeps every row', async () => {
    const out = await attempt(() => new DkzSingle({ Id: null, Name: 'zero' }).destroy());

    expect(out).to.deep.eq({ result: undefined, error: undefined, writes: [] });
    expect(await rows('dkz_single')).to.have.length(2);
  });

  it('a model whose key is undefined resolves without a statement and keeps every row', async () => {
    const model = new DkzSingle({ Name: 'zero' });
    model.Id = undefined;

    const out = await attempt(() => model.destroy());

    expect(out).to.deep.eq({ result: undefined, error: undefined, writes: [] });
    expect(await rows('dkz_single')).to.have.length(2);
  });
});
