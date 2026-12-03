import { DI } from '@spinajs/di';
import { BelongsTo, Connection, Model, ModelBase, Primary, QueryContext, Recursive, SingleRelation } from '@spinajs/orm';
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
@Model('zz_guard_node')
class GuardNode extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public parent_id: number;

  @Recursive()
  @BelongsTo('GuardNode', 'parent_id', 'Id')
  public Parent: SingleRelation<GuardNode>;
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

async function rowsOf(table: string): Promise<Array<Record<string, unknown>>> {
  const rows: unknown = await sqlite().executeOnDb(`SELECT * FROM ${table} ORDER BY Id`, [], QueryContext.Select);
  return Array.isArray(rows) ? rows.filter((r: unknown): r is Record<string, unknown> => typeof r === 'object' && r !== null) : [];
}

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

async function attempt(fn: () => PromiseLike<unknown>) {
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

describe('sqlite: a @Recursive() belongs-to is not checked for its target key', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE IF NOT EXISTS zz_guard_node (Id INTEGER PRIMARY KEY AUTOINCREMENT, Name TEXT, parent_id INTEGER)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await run('DELETE FROM zz_guard_node');
    await run("INSERT INTO zz_guard_node (Id, Name, parent_id) VALUES (1, 'root', NULL)");
  });

  after(() => {
    DI.clearCache();
  });

  it('a @Recursive() belongs-to writes its raw column, whatever its relation holds', async () => {
    const leaf = new GuardNode({ Name: 'leaf', parent_id: 1 });
    leaf.Parent.Value = new GuardNode({ Name: 'unsaved' });

    const out = await attempt(() => leaf.insert());

    expect(out.error).to.eq(undefined);
    expect((await rowsOf('zz_guard_node')).map((r) => [r.Name, r.parent_id])).to.deep.eq([
      ['root', null],
      ['leaf', 1],
    ]);
  });
});
