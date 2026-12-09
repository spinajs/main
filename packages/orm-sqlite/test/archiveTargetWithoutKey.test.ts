import { DI } from '@spinajs/di';
import { Archived, BelongsTo, Connection, Model, ModelBase, OrmException, Primary, QueryContext, SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, UowOrder } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('zz_archived_item')
class ArchivedItem extends ModelBase {
  @Primary()
  public Id: number;

  public Sku: string;

  @Archived()
  public ArchivedAt: DateTime;

  public order_id: number;

  @BelongsTo(UowOrder, 'order_id', 'Id')
  public Order: SingleRelation<UowOrder>;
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

async function stored(): Promise<Record<string, unknown> | undefined> {
  const rows: unknown = await sqlite().executeOnDb('SELECT * FROM zz_archived_item WHERE Id = 1', [], QueryContext.Select);
  return Array.isArray(rows) ? rows.find((r: unknown): r is Record<string, unknown> => typeof r === 'object' && r !== null) : undefined;
}

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

/** The writes `fn` sends, and the error it rejected with. */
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

function loadedItem(): ArchivedItem {
  const item = new ArchivedItem({ Id: 1, Sku: 'a', order_id: 1 });
  item.takeSnapshot();
  return item;
}

function savedOrder(id: number): UowOrder {
  const order = new UowOrder({ Id: id, Total: 0, client_id: 1 });
  order.takeSnapshot();
  return order;
}

describe('sqlite: archive() of a model whose belongs-to holds a target without its key is refused', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE IF NOT EXISTS zz_archived_item (Id INTEGER PRIMARY KEY AUTOINCREMENT, Sku TEXT, ArchivedAt TEXT, order_id INTEGER)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['zz_archived_item', 'uow_order_item', 'uow_order', 'uow_client']) {
      await run(`DELETE FROM ${table}`);
    }
    await run("INSERT INTO uow_client (Id, Name) VALUES (1, 'c')");
    await run('INSERT INTO uow_order (Id, Total, client_id) VALUES (0, 0, 1), (1, 10, 1)');
    await run("INSERT INTO zz_archived_item (Id, Sku, ArchivedAt, order_id) VALUES (1, 'a', NULL, 1)");
  });

  after(() => {
    DI.clearCache();
  });

  it('refuses a belongs-to holding an unsaved owner, which overwrote the stored order_id with NULL', async () => {
    const item = loadedItem();
    item.Order.Value = new UowOrder({ Total: 3, client_id: 1 });
    const archivedAt = item.ArchivedAt;

    const out = await attempt(() => item.archive());

    expect({ resolved: out.error === undefined, order_id: (await stored())?.order_id }).to.deep.eq({ resolved: false, order_id: 1 });
    expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', "update of relation Order of ArchivedItem needs the owner's key value (order_id)");
    expect(out.writes).to.deep.eq([]);
    expect(item.ArchivedAt).to.eq(archivedAt);
  });

  describe('as before', () => {
    it('a detach through attach(null) writes NULL', async () => {
      const item = loadedItem();
      item.Order.attach(null);

      const out = await attempt(() => item.archive());

      expect(out.error).to.eq(undefined);
      const row = await stored();
      expect({ order_id: row?.order_id, archived: row?.ArchivedAt !== null }).to.deep.eq({ order_id: null, archived: true });
    });

    it('a saved owner with key 0 writes 0', async () => {
      const item = loadedItem();
      item.Order.Value = savedOrder(0);

      const out = await attempt(() => item.archive());

      expect(out.error).to.eq(undefined);
      expect((await stored())?.order_id).to.eq(0);
    });

    it('a belongs-to holding no target keeps the stored key', async () => {
      const out = await attempt(() => loadedItem().archive());

      expect(out.error).to.eq(undefined);
      expect((await stored())?.order_id).to.eq(1);
    });
  });
});
