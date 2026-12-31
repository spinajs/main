import { DI } from '@spinajs/di';
import { Archived, Connection, HasMany, Model, ModelBase, OptimisticLockError, OrmException, OrphanPolicy, Primary, QueryContext, Relation, SoftDelete, Version } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('dck_line')
class DckLine extends ModelBase {
  @Primary({ generated: 'assigned' })
  public OrderId: number;

  @Primary({ generated: 'assigned' })
  public Code: string;

  public Qty: number;
}

@Connection('sqlite')
@Model('dck_order')
class DckOrder extends ModelBase {
  @Primary({ generated: 'assigned' })
  public Id: number;

  @HasMany(DckLine, { foreignKey: 'OrderId', primaryKey: 'Id', orphan: OrphanPolicy.Delete })
  public Lines: Relation<DckLine, DckOrder>;
}

@Connection('sqlite')
@Model('dck_soft')
class DckSoft extends ModelBase {
  @Primary({ generated: 'assigned' })
  public OrderId: number;

  @Primary({ generated: 'assigned' })
  public Code: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @Archived()
  public ArchivedAt: DateTime;
}

@Connection('sqlite')
@Model('dck_versioned')
class DckVersioned extends ModelBase {
  @Primary({ generated: 'assigned' })
  public OrderId: number;

  @Primary({ generated: 'assigned' })
  public Code: string;

  @Version()
  public Revision: number;
}

async function run(sql: string): Promise<void> {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  await connection.executeOnDb(sql, [], QueryContext.Schema);
}

interface KeyRow {
  OrderId: number;
  Code: string;
}

async function keys(table: string, where: (row: KeyRow & Record<string, unknown>) => boolean = () => true): Promise<string[]> {
  return (await rows<KeyRow & Record<string, unknown>>(table))
    .filter(where)
    .map((r) => `${r.OrderId}${r.Code}`)
    .sort();
}

describe('sqlite: destroy() by a composite primary key', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE dck_order (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE dck_line (OrderId INTEGER NOT NULL, Code TEXT NOT NULL, Qty INTEGER NULL, PRIMARY KEY (OrderId, Code))');
    await run('CREATE TABLE dck_soft (OrderId INTEGER NOT NULL, Code TEXT NOT NULL, DeletedAt TEXT NULL, ArchivedAt TEXT NULL, PRIMARY KEY (OrderId, Code))');
    await run('CREATE TABLE dck_versioned (OrderId INTEGER NOT NULL, Code TEXT NOT NULL, Revision INTEGER NOT NULL, PRIMARY KEY (OrderId, Code))');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['dck_order', 'dck_line', 'dck_soft', 'dck_versioned']) {
      await run(`DELETE FROM ${table}`);
    }
    await run('INSERT INTO dck_order VALUES (1), (2)');
    await run("INSERT INTO dck_line VALUES (1, 'a', 1), (1, 'b', 1), (2, 'a', 1)");
    await run("INSERT INTO dck_soft (OrderId, Code) VALUES (1, 'a'), (1, 'b'), (2, 'a')");
    await run("INSERT INTO dck_versioned VALUES (1, 'a', 1), (1, 'b', 1), (2, 'a', 1)");
  });

  after(() => {
    DI.clearCache();
  });

  it('an instance deletes its own row only', async () => {
    const line = await DckLine.getOrFail([1, 'a']);

    const capture = captureStatements();
    await line.destroy().finally(() => capture.restore());

    expect(capture.statements.map((s) => [s.context, s.bindings])).to.deep.equal([[QueryContext.Delete, [1, 'a']]]);
    expect(await keys('dck_line')).to.deep.equal(['1b', '2a']);
  });

  it('an instance whose key is not complete sends no statement', async () => {
    const line = new DckLine({ OrderId: 1 });

    expect(await line.destroy()).to.equal(undefined);
    expect(await keys('dck_line')).to.deep.equal(['1a', '1b', '2a']);
  });

  it('a @SoftDelete instance stamps its own row only', async () => {
    const row = await DckSoft.getOrFail([1, 'a']);
    await row.destroy();

    expect(row.DeletedAt).to.be.instanceOf(DateTime);
    expect(await keys('dck_soft')).to.have.length(3);
    expect(await keys('dck_soft', (r) => r.DeletedAt !== null)).to.deep.equal(['1a']);
  });

  it('a @Version instance deletes its own row, and a stale one is refused', async () => {
    const stale = await DckVersioned.getOrFail([1, 'b']);
    await run("UPDATE dck_versioned SET Revision = 2 WHERE OrderId = 1 AND Code = 'b'");

    await (await DckVersioned.getOrFail([1, 'a'])).destroy();
    await expect(stale.destroy()).to.be.rejectedWith(OptimisticLockError);

    expect(await keys('dck_versioned')).to.deep.equal(['1b', '2a']);
  });

  it('an instance archives its own row only', async () => {
    await (await DckSoft.getOrFail([1, 'a'])).archive();

    expect(await keys('dck_soft', (r) => r.ArchivedAt !== null)).to.deep.equal(['1a']);
  });

  it('save() and sync() of a relation delete the removed member only', async () => {
    const saved = await DckOrder.where('Id', 1).populate('Lines').firstOrFail();
    saved.Lines.remove((l) => l.Code === 'a');
    await saved.save();
    expect(await keys('dck_line')).to.deep.equal(['1b', '2a']);

    await run("INSERT INTO dck_line VALUES (1, 'c', 1)");
    const synced = await DckOrder.where('Id', 1).populate('Lines').firstOrFail();
    synced.Lines.remove((l) => l.Code === 'b');
    await synced.Lines.sync();
    expect(await keys('dck_line')).to.deep.equal(['1c', '2a']);
  });

  it('the static destroy() takes a list of keys, or one key as an object', async () => {
    await DckLine.destroy([
      [1, 'a'],
      [2, 'a'],
    ]);
    expect(await keys('dck_line')).to.deep.equal(['1b']);

    await DckLine.destroy({ OrderId: 1, Code: 'b' });
    expect(await keys('dck_line')).to.deep.equal([]);
  });

  it('the static destroy() of one key deletes that row only', async () => {
    await DckLine.destroy([[1, 'a']]);

    expect(await keys('dck_line')).to.deep.equal(['1b', '2a']);
  });

  it('the static destroy() refuses a bare tuple, which reads as a list of keys', async () => {
    expect(() => DckLine.destroy([1, 'a'])).to.throw(OrmException, /composite primary key of DckLine needs an array in key order/);
    expect(await keys('dck_line')).to.have.length(3);
  });

  it('an instance with a single-column key deletes by the same statement as before', async () => {
    const order = await DckOrder.getOrFail(1);

    const capture = captureStatements();
    await order.destroy().finally(() => capture.restore());

    expect(capture.statements.map((s) => [s.expression, s.bindings])).to.deep.equal([['DELETE FROM `dck_order` WHERE `Id` IN (?)', [1]]]);
  });
});
