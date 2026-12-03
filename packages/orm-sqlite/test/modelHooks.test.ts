import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { AfterDelete, AfterInsert, AfterUpdate, Archived, BeforeDelete, BeforeInsert, BeforeUpdate, Connection, Model, ModelBase, ModelHook, ModelHooks, Primary, SoftDelete } from '@spinajs/orm';
import type { ITransactionContext, ModelRowContext, OrmDriver } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import sinon from 'sinon';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows, UowTag } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const CALLS: string[] = [];
const TRANSACTIONS: (ITransactionContext | undefined)[] = [];
let failAt: string | undefined;
let wantsTransaction = false;

function record(what: string): void {
  CALLS.push(what);
  if (failAt === what) throw new Error(`${what} failed`);
}

class Attached extends ModelHook {
  public beforeInsert(ctx: ModelRowContext): void {
    record(`attached:beforeInsert:${ctx.source}`);
  }

  public afterInsert(): void {
    record('attached:afterInsert');
  }
}

@ModelHooks(Attached)
abstract class HookBase extends ModelBase {
  @BeforeInsert()
  public stamp(): void {
    record('base:stamp');
  }
}

@Connection('sqlite')
@Model('hook_item')
class HookItem extends HookBase {
  @Primary()
  public Id: number;

  public Sku: string;

  public order_id: number | null;

  public Note: string | null;

  public override stamp(): void {
    record('item:stamp');
  }

  @BeforeInsert()
  public fillOrder(ctx: ModelRowContext<HookItem>): void {
    record(`item:beforeInsert:${ctx.operation}`);
    this.order_id ??= 7;
  }

  @AfterInsert()
  public inserted(ctx: ModelRowContext<HookItem>): void {
    record(`item:afterInsert:${String(ctx.instance.Id)}`);
  }

  @BeforeUpdate()
  public touch(ctx: ModelRowContext<HookItem>): void {
    record(`item:beforeUpdate:${ctx.operation}`);
    this.Note = 'touched';
  }

  @AfterUpdate()
  public updated(): void {
    record('item:afterUpdate');
  }

  @BeforeDelete()
  public deleting(ctx: ModelRowContext<HookItem>): void {
    record(`item:beforeDelete:${ctx.operation}`);
  }

  @AfterDelete()
  public deleted(): void {
    record('item:afterDelete');
  }
}

@Connection('sqlite')
@Model('hook_soft')
class HookSoft extends ModelBase {
  @Primary()
  public Id: number;

  public Title: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @Archived()
  public ArchivedAt: DateTime;

  @BeforeUpdate()
  public beforeWrite(ctx: ModelRowContext<HookSoft>): void {
    record(`soft:beforeUpdate:${ctx.operation}`);
  }

  @AfterUpdate()
  public afterWrite(ctx: ModelRowContext<HookSoft>): void {
    record(`soft:afterUpdate:${ctx.operation}`);
  }

  @BeforeDelete()
  public beforeRemove(ctx: ModelRowContext<HookSoft>): void {
    record(`soft:beforeDelete:${ctx.operation}`);
  }

  @AfterDelete()
  public afterRemove(ctx: ModelRowContext<HookSoft>): void {
    record(`soft:afterDelete:${ctx.operation}`);
  }
}

class Early extends ModelHook {
  public order = -10;

  public appliesTo(model: Class<ModelBase>): boolean {
    return model === HookItem;
  }

  public beforeInsert(): void {
    record('early:beforeInsert');
  }

  public afterInsert(): void {
    record('early:afterInsert');
  }
}

class Plain extends ModelHook {
  public appliesTo(model: Class<ModelBase>): boolean {
    return model === HookItem;
  }

  public beforeInsert(): void {
    record('plain:beforeInsert');
  }

  public afterInsert(): void {
    record('plain:afterInsert');
  }
}

class Late extends ModelHook {
  public order = 10;

  public appliesTo(model: Class<ModelBase>): boolean {
    return model === HookItem;
  }

  public transactional(): boolean {
    return wantsTransaction;
  }

  public beforeInsert(ctx: ModelRowContext): void {
    TRANSACTIONS.push(ctx.driver.CurrentTransaction);
    record('late:beforeInsert');
  }

  public afterInsert(): void {
    record('late:afterInsert');
  }
}

const APP_WIDE = [Early, Plain, Late];

function sqlite(): OrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return driver;
}

describe('model hooks on instance writes (sqlite)', function () {
  this.timeout(20000);

  before(() => {
    registerUowConnection();
    for (const hook of APP_WIDE) DI.register(hook).as(ModelHook);
  });

  after(() => {
    for (const hook of APP_WIDE) DI.unregister(hook);
  });

  beforeEach(async () => {
    CALLS.length = 0;
    TRANSACTIONS.length = 0;
    failAt = undefined;
    wantsTransaction = false;
    await bootUow();
    await sqlite()
      .schema()
      .createTable('hook_item', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Sku');
        t.int('order_id').notNull();
        t.string('Note');
      });
    await sqlite()
      .schema()
      .createTable('hook_soft', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Title');
        t.dateTime('DeletedAt');
        t.dateTime('ArchivedAt');
      });
    await db().reloadTableInfo();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('changes nothing for a model no hook applies to: no transaction, one statement per write', async () => {
    const transaction = sinon.spy(sqlite(), 'transaction');
    const capture = captureStatements();
    const tag = new UowTag({ Name: 'red' });
    await tag.insert();
    tag.Name = 'blue';
    await tag.update();
    await tag.destroy();
    capture.restore();

    expect(capture.statements).to.have.length(3);
    expect(transaction.called).to.eq(false);
    expect(CALLS).to.deep.eq([]);
  });

  it('lets a before-insert hook fill a NOT NULL column before the instance is converted', async () => {
    const item = new HookItem({ Sku: 'a' });
    await item.insert();

    expect(await rows('hook_item')).to.deep.eq([{ Id: 1, Sku: 'a', order_id: 7, Note: null }]);
    expect(item.Id).to.eq(1);
    expect(item.IsDirty).to.eq(false);
  });

  it('runs app-wide, attached and method hooks by order, in the same order before and after', async () => {
    await new HookItem({ Sku: 'a' }).insert();

    expect(CALLS).to.deep.eq([
      'early:beforeInsert',
      'plain:beforeInsert',
      'attached:beforeInsert:instance',
      'item:stamp',
      'item:beforeInsert:insert',
      'late:beforeInsert',
      'early:afterInsert',
      'plain:afterInsert',
      'attached:afterInsert',
      'item:afterInsert:1',
      'late:afterInsert',
    ]);
  });

  it('runs update hooks only for a write, and writes what a before-update hook changed', async () => {
    const item = new HookItem({ Sku: 'a' });
    await item.insert();
    CALLS.length = 0;

    await item.update();
    expect(CALLS).to.deep.eq([]);

    item.Sku = 'b';
    await item.update();

    expect(CALLS).to.deep.eq(['item:beforeUpdate:update', 'item:afterUpdate']);
    expect((await rows<{ Sku: string; Note: string }>('hook_item'))[0]).to.include({ Sku: 'b', Note: 'touched' });
    expect(item.IsDirty).to.eq(false);
  });

  it('refuses update() of a model without its key before a before-update hook runs', async () => {
    const item = new HookItem({ Sku: 'a', Note: 'x' });

    await expect(item.update()).to.be.rejectedWith('needs its primary key value (Id)');
    expect(CALLS).to.deep.eq([]);
    expect(await rows('hook_item')).to.have.length(0);
  });

  it('runs delete hooks around destroy(), hard and soft', async () => {
    const item = new HookItem({ Sku: 'a' });
    await item.insert();
    const soft = new HookSoft({ Title: 't' });
    await soft.insert();
    CALLS.length = 0;

    await item.destroy();
    await soft.destroy();

    expect(CALLS).to.deep.eq(['item:beforeDelete:delete', 'item:afterDelete', 'soft:beforeDelete:soft-delete', 'soft:afterDelete:soft-delete']);
    expect(await rows('hook_item')).to.have.length(0);
    expect((await rows<{ DeletedAt: unknown }>('hook_soft'))[0].DeletedAt).to.not.eq(null);
  });

  it('runs the update hooks for archive()', async () => {
    const soft = new HookSoft({ Title: 't' });
    await soft.insert();
    CALLS.length = 0;

    await soft.archive();

    expect(CALLS).to.deep.eq(['soft:beforeUpdate:archive', 'soft:afterUpdate:archive']);
    expect((await rows<{ ArchivedAt: unknown }>('hook_soft'))[0].ArchivedAt).to.not.eq(null);
  });

  it('writes nothing when a before hook throws, and rethrows its error', async () => {
    failAt = 'item:beforeInsert:insert';

    await expect(new HookItem({ Sku: 'a' }).insert()).to.be.rejectedWith(Error, 'item:beforeInsert:insert failed');
    expect(await rows('hook_item')).to.have.length(0);
  });

  it('keeps the row when an after hook throws and no hook asked for a transaction', async () => {
    failAt = 'late:afterInsert';

    await expect(new HookItem({ Sku: 'a' }).insert()).to.be.rejectedWith('late:afterInsert failed');
    expect(await rows('hook_item')).to.have.length(1);
  });

  it('rolls the row back when a hook asked for a transaction and an after hook throws', async () => {
    wantsTransaction = true;
    failAt = 'late:afterInsert';

    await expect(new HookItem({ Sku: 'a' }).insert()).to.be.rejectedWith('late:afterInsert failed');
    expect(await rows('hook_item')).to.have.length(0);
    expect(TRANSACTIONS[0]).to.not.eq(undefined);
  });

  it("joins the caller's transaction as it is: no second transaction() call, so no savepoint", async () => {
    wantsTransaction = true;
    const transaction = sinon.spy(sqlite(), 'transaction');
    let callers: ITransactionContext | undefined;

    await expect(
      HookItem.transaction(async (trx) => {
        callers = trx.CurrentTransaction;
        await new HookItem({ Sku: 'a' }).insert();
        throw new Error('caller failed');
      }),
    ).to.be.rejectedWith('caller failed');

    expect(transaction.callCount).to.eq(1);
    expect(TRANSACTIONS).to.deep.eq([callers]);
    expect(await rows('hook_item')).to.have.length(0);
  });
});
