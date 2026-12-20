import { DI } from '@spinajs/di';
import { BelongsTo, Connection, Model, ModelBase, OrmException, Primary, QueryContext, QueryMiddleware, SingleRelation, UpdatedAt } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import sinon from 'sinon';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, UowOrder, UowOrderItem } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('zz_guard_stamped')
class GuardStamped extends ModelBase {
  @Primary()
  public Id: number;

  public Sku: string;

  @UpdatedAt()
  public UpdatedAt: DateTime;

  public order_id: number;

  @BelongsTo(UowOrder, 'order_id', 'Id')
  public Order: SingleRelation<UowOrder>;
}

@Connection('sqlite')
@Model('zz_guard_uuid')
class GuardUuid extends ModelBase {
  @Primary({ generated: 'uuid' })
  public Id: string;

  public order_id: number;

  @BelongsTo(UowOrder, 'order_id', 'Id')
  public Order: SingleRelation<UowOrder>;
}

const BEFORE: string[] = [];
const WANTS_TRANSACTION = { on: false };
const KEY_ON_ASK: { order?: UowOrder } = {};

class SeesEveryStatement extends QueryMiddleware {
  public transactional(): boolean {
    if (KEY_ON_ASK.order) {
      KEY_ON_ASK.order.Id = 1;
    }
    return WANTS_TRANSACTION.on;
  }

  public beforeQueryExecution(): void {
    BEFORE.push('registered');
  }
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

function loaded<T extends ModelBase>(model: T): T {
  model.takeSnapshot();
  return model;
}

const unsavedOrder = () => new UowOrder({ Total: 3, client_id: 1 });
const refusal = (write: string, model: string) => `${write} of relation Order of ${model} needs the owner's key value (order_id)`;

describe('sqlite: the belongs-to key check runs as the first middleware of a model write', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    DI.register(SeesEveryStatement).as(QueryMiddleware);
    await bootUow();
    await run('CREATE TABLE IF NOT EXISTS zz_guard_stamped (Id INTEGER PRIMARY KEY AUTOINCREMENT, Sku TEXT, UpdatedAt TEXT, order_id INTEGER)');
    await run('CREATE TABLE IF NOT EXISTS zz_guard_uuid (Id TEXT PRIMARY KEY, order_id INTEGER)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['zz_guard_stamped', 'zz_guard_uuid', 'uow_order_item', 'uow_order', 'uow_client']) {
      await run(`DELETE FROM ${table}`);
    }
    await run("INSERT INTO uow_client (Id, Name) VALUES (1, 'c')");
    await run('INSERT INTO uow_order (Id, Total, client_id) VALUES (1, 10, 1)');
    await run("INSERT INTO uow_order_item (Id, Sku, Qty, order_id) VALUES (1, 'item 1', 1, 1)");
    await run("INSERT INTO zz_guard_stamped (Id, Sku, UpdatedAt, order_id) VALUES (1, 'a', '2026-01-01T00:00:00.000Z', 1)");
    WANTS_TRANSACTION.on = false;
    KEY_ON_ASK.order = undefined;
    BEFORE.length = 0;
  });

  after(() => {
    DI.clearCache();
  });

  it('a refused write reaches no registered middleware', async () => {
    const child = new UowOrderItem({ Sku: 'new', Qty: 1 });
    child.Order.Value = unsavedOrder();

    const out = await attempt(() => child.insert());

    expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', refusal('insert', 'UowOrderItem'));
    expect(out.writes).to.deep.eq([]);
    expect(BEFORE).to.deep.eq([]);
  });

  it('a refused update() leaves @UpdatedAt as it was', async () => {
    const stamped = loaded(new GuardStamped({ Id: 1, Sku: 'a', UpdatedAt: DateTime.fromISO('2026-01-01T00:00:00.000Z', { zone: 'utc' }), order_id: 1 }));
    const before = stamped.UpdatedAt;
    stamped.Order.Value = unsavedOrder();
    stamped.Sku = 'b';

    const out = await attempt(() => stamped.update());

    expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', refusal('update', 'GuardStamped'));
    expect(stamped.UpdatedAt).to.equal(before);
    expect((await rowsOf('zz_guard_stamped'))[0]?.Sku).to.eq('a');
  });

  it('an update() with nothing changed while its belongs-to holds an unsaved target resolves without a statement and without a refusal', async () => {
    // order_id null, as the unsaved target's key: with a loaded key the foreign key itself would be a change.
    const child = loaded(new UowOrderItem({ Id: 1, Sku: 'item 1', Qty: 1, order_id: null }));
    child.Order.Value = unsavedOrder();
    expect(child.changeSet()).to.deep.eq([]);

    const out = await attempt(() => child.update());

    expect(out.error).to.eq(undefined);
    expect(out.writes).to.deep.eq([]);
  });

  it('an update() of a column set to undefined is a write (NULL), so it is refused like any other', async () => {
    const child = loaded(new UowOrderItem({ Id: 1, Sku: 'item 1', Qty: 1, order_id: null }));
    child.Order.Value = unsavedOrder();
    Reflect.set(child, 'Sku', undefined);

    const out = await attempt(() => child.update());

    expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', refusal('update', 'UowOrderItem'));
    expect(out.writes).to.deep.eq([]);
  });

  it('a refused write is refused inside the transaction a registered middleware asked for', async () => {
    WANTS_TRANSACTION.on = true;
    const child = new UowOrderItem({ Sku: 'new', Qty: 1 });
    child.Order.Value = unsavedOrder();

    const transaction = sinon.spy(sqlite(), 'transaction');
    try {
      const out = await attempt(() => child.insert());

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', refusal('insert', 'UowOrderItem'));
      expect(transaction.calledOnce).to.eq(true);
    } finally {
      transaction.restore();
    }
    expect(BEFORE).to.deep.eq([]);
    expect(await rowsOf('uow_order_item')).to.have.length(1);
    expect(sqlite().Transactions.Current).to.eq(undefined);
  });

  it('an owner keyed after the statement was built is still refused: the statement carries no key', async () => {
    const child = new UowOrderItem({ Sku: 'new', Qty: 1 });
    const order = unsavedOrder();
    child.Order.Value = order;
    KEY_ON_ASK.order = order;

    const out = await attempt(() => child.insert());

    expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', refusal('insert', 'UowOrderItem'));
    expect(out.writes).to.deep.eq([]);
    expect(await rowsOf('uow_order_item')).to.have.length(1);
  });

  it('a refused static insert() puts back the keys it generated, on models and plain objects', async () => {
    const saved = new GuardUuid({ order_id: 1 });
    const refused = new GuardUuid({});
    refused.Order.Value = unsavedOrder();
    const plain: Partial<GuardUuid> = { order_id: 1 };
    const before = [saved.Id, refused.Id];

    const out = await attempt(() => GuardUuid.insert([saved, plain, refused]));

    expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', refusal('insert', 'GuardUuid'));
    expect(out.writes).to.deep.eq([]);
    expect([saved.Id, refused.Id]).to.deep.eq(before);
    expect(Object.keys(plain)).to.deep.eq(['order_id']);
  });
});
