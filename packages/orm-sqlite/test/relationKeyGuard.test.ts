import { DI } from '@spinajs/di';
import { BelongsTo, Connection, Model, ModelBase, OrmException, Primary, QueryContext, QueryMiddleware, SingleRelation, UpdatedAt } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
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

const BEFORE: string[] = [];
const WANTS_TRANSACTION = { on: false };

class SeesEveryStatement extends QueryMiddleware {
  public transactional(): boolean {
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

describe('sqlite: the belongs-to key check runs as the first middleware of a model write', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    DI.register(SeesEveryStatement).as(QueryMiddleware);
    await bootUow();
    await run('CREATE TABLE IF NOT EXISTS zz_guard_stamped (Id INTEGER PRIMARY KEY AUTOINCREMENT, Sku TEXT, UpdatedAt TEXT, order_id INTEGER)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['zz_guard_stamped', 'uow_order_item', 'uow_order', 'uow_client']) {
      await run(`DELETE FROM ${table}`);
    }
    await run("INSERT INTO uow_client (Id, Name) VALUES (1, 'c')");
    await run('INSERT INTO uow_order (Id, Total, client_id) VALUES (1, 10, 1)');
    await run("INSERT INTO uow_order_item (Id, Sku, Qty, order_id) VALUES (1, 'item 1', 1, 1)");
    await run("INSERT INTO zz_guard_stamped (Id, Sku, UpdatedAt, order_id) VALUES (1, 'a', '2026-01-01T00:00:00.000Z', 1)");
    WANTS_TRANSACTION.on = false;
    BEFORE.length = 0;
  });

  after(() => {
    DI.clearCache();
  });

  it('a refused write reaches no registered middleware', async () => {
    const child = new UowOrderItem({ Sku: 'new', Qty: 1 });
    child.Order.Value = unsavedOrder();

    const out = await attempt(() => child.insert());

    expect(out.error).to.be.instanceOf(OrmException);
    expect(out.writes).to.deep.eq([]);
    expect(BEFORE).to.deep.eq([]);
  });

  it('a refused update() leaves @UpdatedAt as it was', async () => {
    const stamped = loaded(new GuardStamped({ Id: 1, Sku: 'a', UpdatedAt: DateTime.fromISO('2026-01-01T00:00:00.000Z', { zone: 'utc' }), order_id: 1 }));
    const before = stamped.UpdatedAt;
    stamped.Order.Value = unsavedOrder();
    stamped.Sku = 'b';

    const out = await attempt(() => stamped.update());

    expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', "update of relation Order of GuardStamped needs the owner's key value (order_id)");
    expect(stamped.UpdatedAt).to.equal(before);
    expect((await rowsOf('zz_guard_stamped'))[0]?.Sku).to.eq('a');
  });

  it('an update() whose change toSql() leaves out resolves without a statement and without a refusal', async () => {
    // order_id null: with a loaded key the foreign key itself is a change, and toSql() writes its column.
    const child = loaded(new UowOrderItem({ Id: 1, Sku: 'item 1', Qty: 1, order_id: null }));
    child.Order.Value = unsavedOrder();
    Reflect.set(child, 'Sku', undefined);

    const out = await attempt(() => child.update());

    expect(out.error).to.eq(undefined);
    expect(out.writes).to.deep.eq([]);
  });

  it('a refused write is refused inside the transaction a registered middleware asked for', async () => {
    WANTS_TRANSACTION.on = true;
    const child = new UowOrderItem({ Sku: 'new', Qty: 1 });
    child.Order.Value = unsavedOrder();

    const out = await attempt(() => child.insert());

    expect(out.error).to.be.instanceOf(OrmException);
    expect(BEFORE).to.deep.eq([]);
    expect(await rowsOf('uow_order_item')).to.have.length(1);
    expect(sqlite().CurrentTransaction).to.eq(undefined);
  });
});
