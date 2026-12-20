import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { Archived, BeforeInsert, Connection, createQuery, DeleteQueryBuilder, Model, ModelBase, ModelHook, Primary, QueryMiddleware, SoftDelete, WriteObserver, writeStatementOf } from '@spinajs/orm';
import type { CapturedWrite, CaptureInterest, ITransactionContext, ModelBulkContext, OrmDriver, QueryBuilder, WriteStatement } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import sinon from 'sinon';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows, UowOrder, UowOrderItem, UowOrderTag, UowTag } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const CALLS: string[] = [];
const RESULTS: unknown[] = [];
const EVENTS: string[] = [];
const TRANSACTIONS: (ITransactionContext | undefined)[] = [];
const WRITES: { query: QueryBuilder; label: string }[] = [];
const BULK = new WeakSet<object>();
let refuse: string | undefined;
let failAfter = false;
let wantsTransaction = false;

@Connection('sqlite')
@Model('hook_bulk')
class BulkItem extends ModelBase {
  @Primary()
  public Id: number;

  public Sku: string;

  public Source: string | null;

  public UpdatedBy: string | null;

  public Locked: string | null;

  @BeforeInsert()
  public rowHook(): void {
    CALLS.push(`row:beforeInsert:${this.Sku}`);
  }
}

@Connection('sqlite')
@Model('hook_bulk_soft')
class BulkSoft extends ModelBase {
  @Primary()
  public Id: number;

  public Sku: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @Archived()
  public ArchivedAt: DateTime;
}

const WATCHED: readonly unknown[] = [BulkItem, BulkSoft, UowOrderItem, UowOrderTag];

/** Use cases 1 to 4 on hook_bulk: narrow, force a column, stamp a column, validate the payload. */
function itemRules(write: WriteStatement): void {
  if (write.kind === 'insert') write.query.forceColumn('Source', 'hook');
  if (write.kind === 'delete') write.query.whereNull('Locked');
  if (write.kind === 'update') {
    if ('Source' in write.query.Value) throw new Error('Source is written once');
    write.query.update({ ...write.query.Value, UpdatedBy: 'hook' }).whereNull('Locked');
  }
}

class Guard extends ModelHook {
  public appliesTo(model: Class<ModelBase>): boolean {
    return WATCHED.includes(model);
  }

  public transactional(): boolean {
    return wantsTransaction;
  }

  public beforeBulk(ctx: ModelBulkContext): void {
    const origin = ctx.relation === undefined ? '' : `:${ctx.relation.owner.name}.${ctx.relation.relation}`;
    CALLS.push(`bulk:before:${ctx.operation}:${ctx.model.name}${origin}`);
    BULK.add(ctx.query);
    TRANSACTIONS.push(ctx.driver.Transactions.Current);
    if (refuse === ctx.operation) throw new Error(`${ctx.operation} refused`);

    const write = writeStatementOf(ctx.query);
    if (write === undefined) return;
    // Use case 12: every junction row names who wrote it.
    if (write.kind === 'insert' && write.model === UowOrderTag) write.query.forceColumn('Note', 'hook');
    // Use case 9: a rule for the statements of one relation's sync().
    if (write.kind === 'delete' && ctx.relation?.relation === 'Items') write.query.where('Sku', '<>', 'pinned');
    if (write.model === BulkItem) itemRules(write);
  }

  public async afterBulk(ctx: ModelBulkContext, result: unknown): Promise<void> {
    CALLS.push(`bulk:after:${ctx.operation}:${ctx.model.name}`);
    RESULTS.push(result);
    // Use case 5: an event that waits for the commit.
    await ctx.driver.Transactions.afterCommit(() => {
      EVENTS.push(`changed:${ctx.model.name}`);
    });
    if (failAfter) throw new Error('afterBulk failed');
  }
}

/** Every write statement on a watched model, in the order the earliest query middleware sees it. */
class Recorder extends QueryMiddleware {
  public order = -5000;

  public afterQueryCreation(): void {}

  public beforeQueryExecution(query: QueryBuilder): void {
    const write = writeStatementOf(query);
    if (write === undefined || !WATCHED.includes(write.model)) return;
    CALLS.push(`middleware:before:${write.kind}`);
    WRITES.push({ query, label: `${write.kind} ${write.model.name}` });
  }

  public afterQueryExecution(query: QueryBuilder): void {
    const write = writeStatementOf(query);
    if (write !== undefined && WATCHED.includes(write.model)) CALLS.push(`middleware:after:${write.kind}`);
  }
}

function sqlite(): OrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return driver;
}

const hooked = (): string[] => CALLS.filter((call) => !call.startsWith('middleware:'));

/** `Sku:Source:UpdatedBy` of every row of hook_bulk, sorted. */
const items = async (): Promise<string[]> => (await rows<{ Sku: string; Source: string | null; UpdatedBy: string | null }>('hook_bulk')).map((row) => `${row.Sku}:${String(row.Source)}:${String(row.UpdatedBy)}`).sort();

function reset(): void {
  CALLS.length = 0;
  RESULTS.length = 0;
  EVENTS.length = 0;
  TRANSACTIONS.length = 0;
  WRITES.length = 0;
}

/** Which hooks a recorded write statement ran: the central rule allows exactly one answer. */
function hooksOf(query: QueryBuilder): string {
  const instance = query.Context.instanceWrite === true;
  const bulk = BULK.has(query);
  if (instance && bulk) return 'BOTH';
  if (instance) return 'instance';
  return bulk ? 'bulk' : 'NONE';
}

async function orderWithItemsAndTag(...skus: string[]): Promise<{ order: UowOrder; red: UowTag }> {
  await UowOrder.insert({ Total: 10 });
  for (const sku of skus) await UowOrderItem.insert({ Sku: sku, Qty: 1, order_id: 1 });
  await UowTag.insert({ Name: 'red' });
  const order = await UowOrder.where({ Id: 1 }).populate('Items').populate('Tags').firstOrFail();
  const red = await UowTag.where({ Id: 1 }).firstOrFail();
  reset();
  return { order, red };
}

describe('model bulk hooks (sqlite)', function () {
  this.timeout(60000);

  before(() => {
    registerUowConnection();
    DI.register(Guard).as(ModelHook);
    DI.register(Recorder).as(QueryMiddleware);
  });

  after(() => {
    DI.unregister(Guard);
    DI.unregister(Recorder);
  });

  beforeEach(async () => {
    refuse = undefined;
    failAfter = false;
    wantsTransaction = false;
    await bootUow();
    await sqlite()
      .schema()
      .createTable('hook_bulk', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Sku');
        t.string('Source');
        t.string('UpdatedBy');
        t.string('Locked');
      });
    await sqlite()
      .schema()
      .createTable('hook_bulk_soft', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Sku');
        t.dateTime('DeletedAt');
        t.dateTime('ArchivedAt');
      });
    await db().reloadTableInfo();
    await BulkItem.insert([
      { Sku: 'a', Locked: null },
      { Sku: 'keep', Locked: 'yes' },
    ]);
    reset();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('adds nothing to the statements of a model no bulk hook applies to', async () => {
    const transaction = sinon.spy(sqlite(), 'transaction');

    await UowTag.insert({ Name: 'red' });
    await UowTag.update({ Name: 'blue' }).where('Id', 1);
    await UowTag.destroy(1);

    expect(transaction.called).to.eq(false);
    expect(CALLS).to.deep.eq([]);
    expect(await rows('uow_tag')).to.have.length(0);
  });

  it('runs around Model.update().where(): before every query middleware and after every one, with the result the caller gets', async () => {
    const answer = await BulkItem.update({ Sku: 'z' }).where('Id', '>', 0);

    expect(CALLS).to.deep.eq(['bulk:before:update:BulkItem', 'middleware:before:update', 'middleware:after:update', 'bulk:after:update:BulkItem']);
    expect(RESULTS).to.deep.eq([answer]);
    expect(answer.RowsAffected).to.eq(1);
    expect(await items()).to.deep.eq(['keep:hook:null', 'z:hook:hook']);
  });

  it("keeps a query middleware's condition on the statement a hook changed: afterBulk gets the statement as it ran", async () => {
    const ran: string[] = [];
    /** Stands for tenancy or an access list: a condition of its own, added after beforeBulk. */
    class Confiner extends QueryMiddleware {
      public order = 80;

      public afterQueryCreation(): void {}

      public beforeQueryExecution(query: QueryBuilder): void {
        const write = writeStatementOf(query);
        if (write?.model === BulkItem && (write.kind === 'update' || write.kind === 'delete')) write.query.where('Sku', '<>', 'guarded');
      }

      public afterQueryExecution(): void {}
    }
    class Seer extends ModelHook {
      public appliesTo(model: Class<ModelBase>): boolean {
        return model === BulkItem;
      }

      public afterBulk(ctx: ModelBulkContext): void {
        const compiled = ctx.query.toDB();
        ran.push(...(Array.isArray(compiled) ? compiled : [compiled]).map((c) => `${c.expression} ${JSON.stringify(c.bindings)}`));
      }
    }
    // The other row: the hook's statement (every unlocked row) WOULD reach it without the middleware's condition.
    await BulkItem.insert({ Sku: 'guarded', Locked: null });
    DI.register(Confiner).as(QueryMiddleware);
    DI.register(Seer).as(ModelHook);
    const capture = captureStatements();
    try {
      await BulkItem.update({ Sku: 'z' }).where('Id', '>', 0);
    } finally {
      capture.restore();
      DI.unregister(Confiner);
      DI.unregister(Seer);
    }

    const executed = capture.statements.map((s) => `${s.expression} ${JSON.stringify(s.bindings)}`);
    expect(executed).to.have.length(1);
    expect(executed[0]).to.match(/`Locked` IS NULL/).and.to.match(/"guarded"/);
    expect(ran).to.deep.eq(executed);
    expect(await items()).to.deep.eq(['guarded:hook:null', 'keep:hook:null', 'z:hook:hook']);
  });

  it('runs around Model.destroy(), as a delete and as the soft delete of a @SoftDelete model', async () => {
    await BulkSoft.insert({ Sku: 's' });
    reset();

    await BulkItem.destroy().where('Id', '>', 0);
    await BulkSoft.destroy(1);

    expect(hooked()).to.deep.eq(['bulk:before:delete:BulkItem', 'bulk:after:delete:BulkItem', 'bulk:before:soft-delete:BulkSoft', 'bulk:after:soft-delete:BulkSoft']);
    expect(await items()).to.deep.eq(['keep:hook:null']);
    expect((await rows<{ DeletedAt: unknown }>('hook_bulk_soft'))[0].DeletedAt).to.not.eq(null);
  });

  it('forces a column on the plain rows of Model.insert()', async () => {
    await BulkItem.insert({ Sku: 'p', Locked: null });

    expect(hooked()).to.deep.eq(['bulk:before:insert:BulkItem', 'bulk:after:insert:BulkItem']);
    expect(await items()).to.deep.eq(['a:hook:null', 'keep:hook:null', 'p:hook:null']);
  });

  it('aborts the statement when beforeBulk throws: no query middleware runs and nothing is written', async () => {
    await expect(Promise.resolve(BulkItem.update({ Source: 'x' }).where('Id', '>', 0))).to.be.rejectedWith('Source is written once');
    refuse = 'delete';
    await expect(Promise.resolve(BulkItem.destroy().where('Id', '>', 0))).to.be.rejectedWith('delete refused');

    expect(CALLS).to.deep.eq(['bulk:before:update:BulkItem', 'bulk:before:delete:BulkItem']);
    expect(await items()).to.deep.eq(['a:hook:null', 'keep:hook:null']);
  });

  it('defers work to the commit, and rolls the statement back with afterBulk only inside a transaction', async () => {
    await sqlite().transaction(async () => {
      await BulkItem.update({ Sku: 'y' }).where('Id', '>', 0);
      expect(EVENTS).to.deep.eq([]);
    });
    expect(EVENTS).to.deep.eq(['changed:BulkItem']);

    failAfter = true;
    await expect(Promise.resolve(BulkItem.update({ Sku: 'z' }).where('Id', '>', 0))).to.be.rejectedWith('afterBulk failed');
    expect(await items()).to.deep.eq(['keep:hook:null', 'z:hook:hook']);

    wantsTransaction = true;
    await expect(Promise.resolve(BulkItem.update({ Sku: 'w' }).where('Id', '>', 0))).to.be.rejectedWith('afterBulk failed');
    expect(await items()).to.deep.eq(['keep:hook:null', 'z:hook:hook']);
    expect(TRANSACTIONS[TRANSACTIONS.length - 1]).to.not.eq(undefined);
  });

  it("joins the caller's transaction as it is: no second transaction() call, so no savepoint", async () => {
    wantsTransaction = true;
    const transaction = sinon.spy(sqlite(), 'transaction');
    let callers: ITransactionContext | undefined;

    await BulkItem.transaction(async (trx) => {
      callers = trx.Transactions.Current;
      await BulkItem.update({ Sku: 'y' }).where('Id', '>', 0);
    });

    expect(transaction.callCount).to.eq(1);
    expect(TRANSACTIONS).to.deep.eq([callers]);
  });

  it('lets the write capture plan the statement beforeBulk left: the column a hook stamps is observed', async () => {
    const seen: string[][] = [];
    class StampedColumns extends WriteObserver {
      public interest(statement: WriteStatement): CaptureInterest | undefined {
        if (statement.model !== BulkItem || statement.kind !== 'update') return undefined;
        // The capture plans and caches the statement whenever _run() asks the middlewares transactional().
        return { columns: Object.keys(statement.query.Value), transactional: true };
      }

      public observe(write: CapturedWrite): Promise<void> {
        seen.push(...write.rows.map((row) => Object.keys(row.after ?? {}).sort()));
        return Promise.resolve();
      }
    }

    DI.register(StampedColumns).as(WriteObserver);
    try {
      await BulkItem.update({ Sku: 'z' }).where('Id', '>', 0);
    } finally {
      DI.unregister(StampedColumns);
    }

    expect(seen).to.deep.eq([['Id', 'Sku', 'UpdatedBy']]);
  });

  it('runs for the orphan and junction statements of save(), inside its transaction', async () => {
    const { order, red } = await orderWithItemsAndTag('A');

    order.Items.remove((item) => item.Sku === 'A');
    order.Tags.push(red);
    await order.save();

    expect(hooked()).to.deep.eq(['bulk:before:insert:UowOrderTag', 'bulk:after:insert:UowOrderTag', 'bulk:before:delete:UowOrderItem', 'bulk:after:delete:UowOrderItem']);
    expect(TRANSACTIONS.every((transaction) => transaction !== undefined)).to.eq(true);
    expect(await rows('uow_order_item')).to.have.length(0);
    expect((await rows<{ Note: string | null }>('uow_order_tag')).map((link) => link.Note)).to.deep.eq(['hook']);
  });

  it('names the relation of a sync() statement, and runs for the link rows update() inserts', async () => {
    const { order, red } = await orderWithItemsAndTag('A', 'pinned');

    order.Items.empty();
    await order.Items.sync();
    order.Tags.push(red);
    await order.Tags.update();

    expect(hooked()).to.deep.eq(['bulk:before:delete:UowOrderItem:UowOrder.Items', 'bulk:after:delete:UowOrderItem', 'bulk:before:insert:UowOrderTag', 'bulk:after:insert:UowOrderTag']);
    expect((await rows<{ Sku: string }>('uow_order_item')).map((item) => item.Sku)).to.deep.eq(['pinned']);
    expect((await rows<{ Note: string | null }>('uow_order_tag')).map((link) => link.Note)).to.deep.eq(['hook']);
  });

  it('never runs for an instance write: insert(), update(), destroy(), Model.insert(instance), the rows of save() and archive()', async () => {
    const item = new BulkItem({ Sku: 'm' });
    await item.insert();
    item.Sku = 'n';
    await item.update();
    await item.destroy();
    await BulkItem.insert(new BulkItem({ Sku: 'o' }));
    const saved = new BulkItem({ Sku: 's' });
    await saved.save();
    saved.Sku = 't';
    await saved.save();
    const soft = new BulkSoft({ Sku: 'r' });
    await soft.insert();
    await soft.archive();

    expect(hooked()).to.deep.eq(['row:beforeInsert:m', 'row:beforeInsert:o', 'row:beforeInsert:s']);
    expect(WRITES.map((write) => `${write.label}: ${hooksOf(write.query)}`)).to.deep.eq([
      'insert BulkItem: instance',
      'update BulkItem: instance',
      'delete BulkItem: instance',
      'insert BulkItem: instance',
      'insert BulkItem: instance',
      'update BulkItem: instance',
      'insert BulkSoft: instance',
      'update BulkSoft: instance',
    ]);
    expect(await items()).to.deep.eq(['a:hook:null', 'keep:hook:null', 'o:null:null', 't:null:null']);
  });

  it('runs the bulk pair once for a list with a plain row, inside the row hooks of its instances', async () => {
    await BulkItem.insert([new BulkItem({ Sku: 'i', Locked: null }), { Sku: 'q', Source: null, UpdatedBy: null, Locked: null }]);

    expect(hooked()).to.deep.eq(['row:beforeInsert:i', 'bulk:before:insert:BulkItem', 'bulk:after:insert:BulkItem']);
    expect(WRITES.map((write) => hooksOf(write.query))).to.deep.eq(['bulk']);
    expect(await items()).to.deep.eq(['a:hook:null', 'i:hook:null', 'keep:hook:null', 'q:hook:null']);
  });

  it('leaves no model write statement without a hook: each one is an instance write or ran the bulk pair, never both', async () => {
    const { order, red } = await orderWithItemsAndTag();

    await BulkItem.insert({ Sku: 'p', Locked: null });
    await BulkItem.update({ Sku: 'z' }).where('Sku', 'p');
    await new BulkItem({ Sku: 'm' }).insert();
    order.Items.push(new UowOrderItem({ Sku: 'A', Qty: 1 }));
    order.Tags.push(red);
    await order.save();
    order.Items.empty();
    order.Tags.empty();
    await order.Items.sync();
    await order.Tags.sync();
    // A builder made by hand, as the scheduler's retention makes its deletes.
    await createQuery(BulkItem, DeleteQueryBuilder).query.where('Sku', 'z');
    await BulkItem.destroy().where('Id', '>', 0);

    expect(WRITES.map((write) => `${write.label}: ${hooksOf(write.query)}`)).to.deep.eq([
      'insert BulkItem: bulk',
      'update BulkItem: bulk',
      'insert BulkItem: instance',
      'insert UowOrderItem: instance',
      'insert UowOrderTag: bulk',
      'delete UowOrderItem: bulk',
      'delete UowOrderTag: bulk',
      'delete BulkItem: bulk',
      'delete BulkItem: bulk',
    ]);
  });
});
