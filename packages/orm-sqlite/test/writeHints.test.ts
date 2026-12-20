import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Archived, Connection, executeSql, Model, ModelBase, Primary, QueryContext, QueryMiddleware, sql } from '@spinajs/orm';
import type { QueryBuilder, WriteHint } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, UowClient, UowOrder, UowOrderItem, UowOrderTag, UowTag } from './uowFixture.js';

@Connection('sqlite')
@Model('wh_archived')
class WhArchived extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  @Archived()
  public ArchivedAt: DateTime;
}

interface ISeenWrite {
  table: string;
  hints: readonly WriteHint[] | undefined;
}

const seen: ISeenWrite[] = [];

class HintProbe extends QueryMiddleware {
  public afterQueryCreation(): void {}

  public beforeQueryExecution(): void {}

  public afterQueryExecution(query: QueryBuilder): void {
    if (query.QueryContext !== QueryContext.Select) {
      seen.push({ table: query.Table, hints: query.Context.writeHints });
    }
  }
}

function onlyHint(write: ISeenWrite | undefined): WriteHint {
  expect(write?.hints).to.have.length(1);
  const [hint] = write?.hints ?? [];
  return hint;
}

function sqlite(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not open');
  }

  return driver;
}

describe('Transactions.writtenTables', function () {
  this.timeout(10000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
  });

  afterEach(() => DI.clearCache());

  it('is undefined outside a transaction', async () => {
    await UowTag.insert({ Name: 'red' });

    expect(sqlite().Transactions.writtenTables()).to.eq(undefined);
  });

  it('lists each table the transaction wrote once, lower-cased, and no select', async () => {
    await sqlite().transaction(async (driver) => {
      expect(driver.Transactions.writtenTables()).to.deep.equal([]);

      await UowTag.insert({ Name: 'red' });
      await UowTag.insert({ Name: 'blue' });
      await UowClient.query();

      expect(driver.Transactions.writtenTables()).to.deep.equal(['uow_tag']);
    });
  });

  // A statement beside an open savepoint records its table before it waits for its turn: a cut at the rollback would drop it.
  it('keeps the table of a rolled-back savepoint listed', async () => {
    await sqlite().transaction(async (driver) => {
      await UowTag.insert({ Name: 'red' });
      await driver
        .transaction(async () => {
          await UowClient.insert({ Name: 'gone' });
          throw new Error('undo');
        })
        .catch(() => undefined);

      expect(driver.Transactions.writtenTables()).to.deep.equal(['uow_tag', 'uow_client']);

      await driver.transaction(async () => {
        await UowClient.insert({ Name: 'kept' });
      });

      expect(driver.Transactions.writtenTables()).to.deep.equal(['uow_tag', 'uow_client']);
    });
  });

  it('says all after a write that names no table', async () => {
    await sqlite().transaction(async (driver) => {
      await executeSql(sql`UPDATE uow_tag SET Name = 'x'`, { connection: 'sqlite' });

      expect(driver.Transactions.writtenTables()).to.eq('all');
    });
  });

  // A chunked insert inside the caller's transaction has no savepoint: a failing chunk leaves the earlier ones written.
  it('lists the table of a write that failed', async () => {
    await sqlite().insert().into('uow_tag').values({ Id: 1, Name: 'red' });

    await sqlite().transaction(async (driver) => {
      let failed = false;
      try {
        await driver.insert().into('uow_tag').values({ Id: 1, Name: 'again' });
      } catch {
        failed = true;
      }

      expect(failed).to.eq(true);
      expect(driver.Transactions.writtenTables()).to.deep.equal(['uow_tag']);
    });
  });

  it('lists a table named in upper case in lower case', async () => {
    let tables: unknown;
    await sqlite().transaction(async () => {
      await sqlite().update().in('UOW_TAG').update({ Name: 'x' }).where('Id', 1);
      tables = sqlite().Transactions.writtenTables();
    });

    expect(tables).to.deep.equal(['uow_tag']);
  });

  it('lists the table an alterTable() without a rename changes', async () => {
    await sqlite().transaction(async (driver) => {
      await driver.schema().alterTable('uow_tag', (table) => {
        table.string('Color');
      });

      expect(driver.Transactions.writtenTables()).to.deep.equal(['uow_tag']);
    });
  });

  it('lists the old and the new name of a table an alterTable() renames', async () => {
    await sqlite().transaction(async (driver) => {
      await driver.schema().alterTable('uow_tag', (table) => {
        table.rename('uow_label');
      });

      expect(driver.Transactions.writtenTables()).to.deep.equal(['uow_tag', 'uow_label']);
    });
  });

  // SQLite drops an index by its name alone: the statement names no table.
  it('says all after an index drop that names no table', async () => {
    await sqlite().index().name('ix_uow_tag_name').table('uow_tag').columns(['Name']);

    await sqlite().transaction(async (driver) => {
      await driver.index().name('ix_uow_tag_name').drop();

      expect(driver.Transactions.writtenTables()).to.eq('all');
    });
  });

  it('lists the table of an index created on it', async () => {
    await sqlite().transaction(async (driver) => {
      await driver.index().name('ix_uow_tag_name').table('uow_tag').columns(['Name']);

      expect(driver.Transactions.writtenTables()).to.deep.equal(['uow_tag']);
    });
  });
});

describe('write hints', function () {
  this.timeout(10000);

  before(() => {
    registerUowConnection();
    DI.register(HintProbe).as(QueryMiddleware);
  });

  after(() => {
    DI.unregister(HintProbe);
  });

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'ann' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
    await UowOrderItem.insert([
      { Sku: 'A', Qty: 1, order_id: 1 },
      { Sku: 'B', Qty: 2, order_id: 1 },
    ]);
    await UowTag.insert({ Name: 'red' });
    await UowOrderTag.insert({ order_id: 1, tag_id: 1, Note: '' });
    seen.length = 0;
  });

  afterEach(() => DI.clearCache());

  it('carries the key, the loaded row and the written columns of an instance update', async () => {
    const client: UowClient = await UowClient.getOrFail(1);
    client.Name = 'amy';
    await client.update();

    const hint = onlyHint(seen[0]);
    expect(hint.key).to.eq(1);
    expect(hint.before).to.include({ Id: 1, Name: 'ann' });
    expect(hint.after).to.deep.equal({ Name: 'amy' });
  });

  // writeBackRelationKeys() copies the relation's key onto the column only after the statement.
  it('carries the owner key a belongs-to was re-pointed to through its relation', async () => {
    await UowOrder.insert({ Total: 20, client_id: 1 });
    const item: UowOrderItem = await UowOrderItem.getOrFail(1);
    item.Order.Value = await UowOrder.getOrFail(2);
    seen.length = 0;

    await item.update();

    const hint = onlyHint(seen[0]);
    expect(hint.before).to.include({ order_id: 1 });
    expect(hint.after).to.deep.equal({ order_id: 2 });
  });

  it('names only the written columns while a belongs-to holds its loaded owner', async () => {
    const item: UowOrderItem = await UowOrderItem.getOrFail(1);
    item.Order.Value = await UowOrder.getOrFail(1);
    item.Qty = 5;
    seen.length = 0;

    await item.update();

    expect(onlyHint(seen[0]).after).to.deep.equal({ Qty: 5 });
  });

  it('carries the key and the loaded row of an instance destroy', async () => {
    const client: UowClient = await UowClient.getOrFail(1);
    await client.destroy();

    const hint = onlyHint(seen[0]);
    expect(hint.key).to.eq(1);
    expect(hint.before).to.include({ Id: 1, Name: 'ann' });
    expect(hint.after).to.eq(undefined);
  });

  it('carries the key, the loaded row, the pending columns and the archived-at column of an instance archive', async () => {
    await sqlite()
      .schema()
      .createTable('wh_archived', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Name');
        t.dateTime('ArchivedAt');
      });
    await db().reloadTableInfo();
    await WhArchived.insert({ Name: 'kept' });
    const model: WhArchived = await WhArchived.getOrFail(1);
    model.Name = 'renamed';
    seen.length = 0;

    await model.archive();

    const hint = onlyHint(seen[0]);
    expect(hint.key).to.eq(1);
    expect(hint.before).to.include({ Id: 1, Name: 'kept' });
    expect(hint.after).to.deep.equal({ Name: 'renamed', ArchivedAt: model.ArchivedAt });
  });

  it('has no old values for an instance that was never loaded', async () => {
    await new UowClient({ Id: 1, Name: 'zed' }).update();

    const hint = onlyHint(seen[0]);
    expect(hint.key).to.eq(1);
    expect(hint.before).to.eq(undefined);
    expect(hint.after).to.deep.equal({ Name: 'zed' });
  });

  it('attaches none to an insert or to a statement written by hand', async () => {
    await new UowClient({ Name: 'bob' }).insert();
    await UowClient.update({ Name: 'cyd' }).where('Id', 2);
    await UowClient.destroy(2);

    expect(seen.map((w) => w.hints)).to.deep.equal([undefined, undefined, undefined]);
  });

  it('carries hints on the statements of a graph save that know their rows, and adds no statement', async () => {
    const order: UowOrder = await UowOrder.where({ Id: 1 }).populate('Items').populate('Tags').first();
    order.Total = 20;
    order.Items.empty();
    order.Tags.empty();

    const { statements, restore } = captureStatements();
    try {
      await order.save();
    } finally {
      restore();
    }

    expect(statements.map((s) => s.context)).to.deep.equal([QueryContext.Update, QueryContext.Delete, QueryContext.Delete]);
    expect(seen.map((w) => [w.table, w.hints?.map((h) => h.key)])).to.deep.equal([
      ['uow_order', [1]],
      ['uow_order_tag', undefined],
      ['uow_order_item', [1, 2]],
    ]);

    const hint = onlyHint(seen[0]);
    expect(hint.before).to.include({ Total: 10, client_id: 1 });
    expect(hint.after).to.deep.equal({ Total: 20 });
  });

  // A hint is read as "these are the rows": one naming too few leaves the others stale.
  it('names every orphan a save nullifies', async () => {
    await UowOrder.insert({ Total: 20, client_id: 1 });
    seen.length = 0;
    const client: UowClient = await UowClient.where({ Id: 1 }).populate('Orders').first();
    client.Orders.empty();
    await client.save();

    expect(seen.map((w) => [w.table, w.hints])).to.deep.equal([['uow_order', [{ key: 1 }, { key: 2 }]]]);
  });

  it('carries the key and the changed junction column of a keyed junction update', async () => {
    const order: UowOrder = await UowOrder.where({ Id: 1 }).populate('Tags').first();
    order.Tags.junction<UowOrderTag>(order.Tags[0])!.Note = 'new';
    await order.save();

    const hint = onlyHint(seen.find((w) => w.table === 'uow_order_tag'));
    expect(hint).to.deep.include({ key: 1, after: { Note: 'new' } });
    expect(hint.before).to.include({ Note: '' });
  });
});
