import { DI } from '@spinajs/di';
import { BelongsTo, Connection, insertModel, Model, ModelBase, OrmException, Primary, QueryContext, SingleRelation, Version } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, UowOrder, UowOrderItem } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** Versioned, so a static insert that stamps an element before refusing another one shows. */
@Connection('sqlite')
@Model('zz_static_insert_item')
class StaticInsertItem extends ModelBase {
  @Primary()
  public Id: number;

  public Sku: string;

  @Version()
  public Revision: number;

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

async function rowsOf(table: string): Promise<Array<Record<string, unknown>>> {
  const rows: unknown = await sqlite().executeOnDb(`SELECT * FROM ${table} ORDER BY Id`, [], QueryContext.Select);
  return Array.isArray(rows) ? rows.filter((r: unknown): r is Record<string, unknown> => typeof r === 'object' && r !== null) : [];
}

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

/** The writes `fn` sends, and what it resolved with or rejected with. */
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

function loaded<T extends ModelBase>(model: T): T {
  model.takeSnapshot();
  return model;
}

const unsavedOrder = () => new UowOrder({ Total: 3, client_id: 1 });
const savedOrder = (id: number) => loaded(new UowOrder({ Id: id, Total: 0, client_id: 1 }));
const refusal = (model: string) => `insert of relation Order of ${model} needs the owner's key value (order_id)`;

function itemOf(order: UowOrder): UowOrderItem {
  const item = new UowOrderItem({ Sku: 'new', Qty: 1 });
  item.Order.Value = order;
  return item;
}

function versionedOf(sku: string, order: UowOrder): StaticInsertItem {
  const item = new StaticInsertItem({ Sku: sku });
  item.Order.Value = order;
  return item;
}

describe('sqlite: the static insert() of a model whose belongs-to holds a target without its key is refused', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE IF NOT EXISTS zz_static_insert_item (Id INTEGER PRIMARY KEY AUTOINCREMENT, Sku TEXT, Revision INTEGER NOT NULL, order_id INTEGER)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['zz_static_insert_item', 'uow_order_item', 'uow_order', 'uow_client']) {
      await run(`DELETE FROM ${table}`);
    }
    await run("INSERT INTO uow_client (Id, Name) VALUES (1, 'c')");
    await run('INSERT INTO uow_order (Id, Total, client_id) VALUES (0, 0, 1), (1, 10, 1)');
    await run("INSERT INTO uow_order_item (Id, Sku, Qty, order_id) VALUES (1, 'item 1', 1, 1)");
  });

  after(() => {
    DI.clearCache();
  });

  describe('refused before the statement', () => {
    it('Model.insert(model) of a child whose belongs-to holds an unsaved owner, which stored order_id NULL', async () => {
      const out = await attempt(() => UowOrderItem.insert(itemOf(unsavedOrder())));

      expect({ resolved: out.error === undefined, rows: (await rowsOf('uow_order_item')).length }).to.deep.eq({ resolved: false, rows: 1 });
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', refusal('UowOrderItem'));
      expect(out.writes).to.deep.eq([]);
    });

    it('Model.insert([models]) whose second element holds an unsaved owner, before any element is stamped', async () => {
      const first = versionedOf('a', savedOrder(1));
      const second = versionedOf('b', unsavedOrder());
      const before = [first.Id, first.Revision, second.Revision];

      const out = await attempt(() => StaticInsertItem.insert([first, second]));

      expect({ resolved: out.error === undefined, rows: (await rowsOf('zz_static_insert_item')).length }).to.deep.eq({ resolved: false, rows: 0 });
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', refusal('StaticInsertItem'));
      expect(out.writes).to.deep.eq([]);
      expect([first.Id, first.Revision, second.Revision]).to.deep.eq(before);
    });

    it('insertModel([model]) of a child whose belongs-to holds an unsaved owner', async () => {
      const out = await attempt(() => insertModel([itemOf(unsavedOrder())]));

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', refusal('UowOrderItem'));
      expect(out.writes).to.deep.eq([]);
      expect(await rowsOf('uow_order_item')).to.have.length(1);
    });
  });

  describe('as before', () => {
    it('a plain object with its key is inserted', async () => {
      const out = await attempt(() => UowOrderItem.insert({ Sku: 'new', Qty: 1, order_id: 1 }));

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['INSERT INTO `uow_order_item` (`Sku`,`Qty`,`order_id`) VALUES (?,?,?)  RETURNING `Id`', ['new', 1, 1]]]);
    });

    it('models whose owners are saved, key 0 among them, are inserted with the keys', async () => {
      const out = await attempt(() => UowOrderItem.insert([itemOf(savedOrder(0)), itemOf(savedOrder(1))]));

      expect(out.error).to.eq(undefined);
      expect((await rowsOf('uow_order_item')).map((r) => r.order_id)).to.deep.eq([1, 0, 1]);
    });

    it('an empty array resolves an empty result without a statement', async () => {
      const out = await attempt(() => UowOrderItem.insert([]));

      expect(out).to.deep.eq({ result: { RowsAffected: 0, LastInsertId: 0 }, error: undefined, writes: [] });
    });
  });
});
