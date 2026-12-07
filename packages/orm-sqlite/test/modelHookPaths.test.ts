import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { AfterInsert, AfterLoad, AfterUpdate, BeforeInsert, BeforeUpdate, BelongsTo, Connection, Model, ModelBase, ModelHook, Primary, SortOrder } from '@spinajs/orm';
import type { ModelRowContext, OrmDriver, SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import sinon from 'sinon';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows, UowOrder, UowOrderItem, UowTag } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const CALLS: string[] = [];
const KEYS: unknown[] = [];
let failAfterInsert = false;
let wantsTransaction = false;
let undoSku = false;
let failAfterLoad = false;

@Connection('sqlite')
@Model('hook_path_item')
class PathItem extends ModelBase<PathItem> {
  @Primary()
  public Id: number;

  public Sku: string;

  public order_id: number | null;

  @BeforeInsert()
  public defaultOrder(ctx: ModelRowContext<PathItem>): void {
    CALLS.push(`beforeInsert:${ctx.source}:${this.Sku}`);
    this.order_id ??= 7;
  }

  @AfterInsert()
  public inserted(ctx: ModelRowContext<PathItem>): void {
    CALLS.push(`afterInsert:${ctx.source}:${this.Sku}`);
    KEYS.push(this.Id);
  }

  @BeforeUpdate()
  public touch(ctx: ModelRowContext<PathItem>): void {
    CALLS.push(`beforeUpdate:${ctx.source}:${this.Sku}`);
    this.order_id = 9;
    if (undoSku) this.Sku = 's';
  }

  @AfterUpdate()
  public updated(ctx: ModelRowContext<PathItem>): void {
    CALLS.push(`afterUpdate:${ctx.source}:${this.Sku}`);
  }

  @AfterLoad()
  public loaded(ctx: ModelRowContext<PathItem>): void {
    CALLS.push(`afterLoad:${ctx.source}:${this.Sku}:${String(this.IsDirty)}`);
  }
}

@Connection('sqlite')
@Model('hook_path_owned')
class PathOwned extends ModelBase<PathOwned> {
  @Primary()
  public Id: number;

  public Sku: string;

  public order_id: number | null;

  @BelongsTo(UowOrder, 'order_id', 'Id')
  public Order: SingleRelation<UowOrder>;

  @BeforeInsert()
  public pointAtUnsaved(ctx: ModelRowContext<PathOwned>): void {
    CALLS.push(`owned:${ctx.event}:${ctx.source}:${this.Sku}`);
    this.Order.Value = new UowOrder({ Total: 3, client_id: 1 });
  }
}

@Connection('sqlite')
@Model('hook_path_coded')
class PathCoded extends ModelBase<PathCoded> {
  @Primary({ generated: 'assigned' })
  public Code: string;

  public Name: string;

  @BeforeInsert()
  public code(): void {
    this.Code ??= `code-${this.Name}`;
  }
}

class ItemLoadHook extends ModelHook {
  public appliesTo(model: Class<ModelBase>): boolean {
    return model === UowOrderItem;
  }

  public afterLoad(ctx: ModelRowContext): void {
    CALLS.push(`item:afterLoad:${ctx.source}`);
  }
}

/** Asks for a transaction, and fails after the insert, when the test says so. */
class FailingAfterInsert extends ModelHook {
  public appliesTo(model: Class<ModelBase>): boolean {
    return model === PathItem;
  }

  public transactional(): boolean {
    return failAfterInsert || wantsTransaction;
  }

  public afterInsert(): void {
    if (failAfterInsert) throw new Error('afterInsert failed');
  }

  public afterLoad(): void {
    if (failAfterLoad) throw new Error('afterLoad failed');
  }
}

const APP_WIDE = [ItemLoadHook, FailingAfterInsert];

function sqlite(): OrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return driver;
}

describe('model hooks on static inserts, save() and loads (sqlite)', function () {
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
    KEYS.length = 0;
    failAfterInsert = false;
    wantsTransaction = false;
    undoSku = false;
    failAfterLoad = false;
    await bootUow();
    await sqlite()
      .schema()
      .createTable('hook_path_item', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Sku');
        t.int('order_id').notNull();
      });
    await sqlite()
      .schema()
      .createTable('hook_path_owned', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Sku');
        t.int('order_id');
      });
    await sqlite()
      .schema()
      .createTable('hook_path_coded', (t) => {
        t.string('Code').primaryKey();
        t.string('Name');
      });
    await db().reloadTableInfo();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('runs the insert hooks of an instance passed to Model.insert(), after the key is backfilled', async () => {
    await PathItem.insert(new PathItem({ Sku: 'a' }));

    expect(CALLS).to.deep.eq(['beforeInsert:static:a', 'afterInsert:static:a']);
    expect(KEYS).to.deep.eq([1]);
    expect((await rows<{ order_id: number }>('hook_path_item'))[0].order_id).to.eq(7);
  });

  it('runs every before hook of a list, then the statement, then every after hook', async () => {
    await PathItem.insert([new PathItem({ Sku: 'a' }), new PathItem({ Sku: 'b' })]);

    expect(CALLS).to.deep.eq(['beforeInsert:static:a', 'beforeInsert:static:b', 'afterInsert:static:a', 'afterInsert:static:b']);
    expect(await rows('hook_path_item')).to.have.length(2);
  });

  it('runs no row hook for a plain object', async () => {
    await PathItem.insert({ Sku: 'p', order_id: 1 });

    expect(CALLS).to.deep.eq([]);
  });

  it('runs the insert hooks through getOrCreate() and create()', async () => {
    await PathItem.getOrCreate(null, { Sku: 'g' });
    await PathItem.create({ Sku: 'c' });

    expect(CALLS).to.deep.eq(['beforeInsert:instance:g', 'afterInsert:instance:g', 'beforeInsert:instance:c', 'afterInsert:instance:c']);
  });

  it('rolls Model.insert() back when a hook asked for a transaction and an after hook throws', async () => {
    failAfterInsert = true;

    await expect(Promise.resolve(PathItem.insert([new PathItem({ Sku: 'a' }), new PathItem({ Sku: 'b' })]))).to.be.rejectedWith('afterInsert failed');
    expect(await rows('hook_path_item')).to.have.length(0);
  });

  it("joins the caller's transaction with parallel Model.insert() calls: one transaction() call, so no savepoint", async () => {
    wantsTransaction = true;
    const transaction = sinon.spy(sqlite(), 'transaction');

    await expect(
      PathItem.transaction(async () => {
        await Promise.all([PathItem.insert(new PathItem({ Sku: 'a' })), PathItem.insert([new PathItem({ Sku: 'b' })])]);
        throw new Error('caller failed');
      }),
    ).to.be.rejectedWith('caller failed');

    expect(transaction.callCount).to.eq(1);
    expect(CALLS).to.have.length(4);
    expect(await rows('hook_path_item')).to.have.length(0);
  });

  it('refuses a belongs-to target a static before hook left without its key: after the hooks, before any statement', async () => {
    const capture = captureStatements();
    await expect(Promise.resolve(PathOwned.insert(new PathOwned({ Sku: 'a' })))).to.be.rejectedWith("insert of relation Order of PathOwned needs the owner's key value (order_id)");
    await expect(Promise.resolve(PathOwned.insert([new PathOwned({ Sku: 'b' }), new PathOwned({ Sku: 'c' })]))).to.be.rejectedWith("insert of relation Order of PathOwned needs the owner's key value (order_id)");
    capture.restore();

    expect(CALLS).to.deep.eq(['owned:beforeInsert:static:a', 'owned:beforeInsert:static:b', 'owned:beforeInsert:static:c']);
    expect(capture.statements).to.deep.eq([]);
  });

  it('lets a static before-insert hook supply an assigned key', async () => {
    await PathCoded.insert(new PathCoded({ Name: 'x' }));
    await PathCoded.insert([new PathCoded({ Name: 'y' }), new PathCoded({ Name: 'z' })]);

    expect((await rows<{ Code: string }>('hook_path_coded')).map((r) => r.Code)).to.deep.eq(['code-x', 'code-y', 'code-z']);
  });

  it('changes nothing for Model.insert() and save() of a model no hook applies to', async () => {
    const transaction = sinon.spy(sqlite(), 'transaction');
    const capture = captureStatements();
    await UowTag.insert(new UowTag({ Name: 'a' }));
    await UowTag.insert([new UowTag({ Name: 'b' }), new UowTag({ Name: 'c' })]);
    const tag = new UowTag({ Name: 'd' });
    await tag.save();
    tag.Name = 'e';
    await tag.save();
    capture.restore();

    expect(capture.statements).to.have.length(4);
    expect(transaction.callCount).to.eq(2);
    expect(CALLS).to.deep.eq([]);
  });

  it('runs the insert and update hooks of save(), and writes what a before-update hook changed', async () => {
    const item = new PathItem({ Sku: 's' });
    await item.save();
    item.Sku = 't';
    await item.save();

    expect(CALLS).to.deep.eq(['beforeInsert:unit-of-work:s', 'afterInsert:unit-of-work:s', 'beforeUpdate:unit-of-work:t', 'afterUpdate:unit-of-work:t']);
    expect((await rows<{ Sku: string; order_id: number }>('hook_path_item'))[0]).to.include({ Sku: 't', order_id: 9 });
  });

  it('runs the after-update hooks of save() when a before hook undid the change, with no statement', async () => {
    const item = new PathItem({ Sku: 's', order_id: 9 });
    await item.save();
    CALLS.length = 0;
    undoSku = true;
    item.Sku = 't';

    const capture = captureStatements();
    await item.save();
    capture.restore();

    expect(CALLS).to.deep.eq(['beforeUpdate:unit-of-work:t', 'afterUpdate:unit-of-work:s']);
    expect(capture.statements).to.deep.eq([]);
  });

  it('refuses save() of a model without its key before any update hook', async () => {
    const item = new PathItem({ Sku: 's', order_id: 1 });
    item.takeSnapshot();
    item.Sku = 't';

    await expect(item.save()).to.be.rejectedWith('update of PathItem needs its primary key value (Id)');
    expect(CALLS).to.deep.eq([]);
  });

  it('runs afterLoad for every model a select hydrates, after the snapshot, and not for asRaw()', async () => {
    await PathItem.insert({ Sku: 'l', order_id: 1 });
    const [loaded] = await PathItem.where('Sku', 'l');
    await PathItem.where('Sku', 'l').first();
    await PathItem.query().asRaw();

    expect(CALLS).to.deep.eq(['afterLoad:select:l:false', 'afterLoad:select:l:false']);
    expect(loaded.IsDirty).to.eq(false);
  });

  it('runs afterLoad for the members of a hasMany populate', async () => {
    await UowOrder.insert({ Total: 10 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });

    await UowOrder.where({ Id: 1 }).populate('Items').first();

    expect(CALLS).to.deep.eq(['item:afterLoad:select']);
  });

  it('runs afterLoad of a populated parent after its children are attached', async () => {
    class OrderLoadHook extends ModelHook {
      public appliesTo(model: Class<ModelBase>): boolean {
        return model === UowOrder;
      }

      public afterLoad(ctx: ModelRowContext): void {
        CALLS.push(`order:afterLoad:${String((ctx.instance as UowOrder).Items.length)}`);
      }
    }
    await UowOrder.insert({ Total: 10 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });

    DI.register(OrderLoadHook).as(ModelHook);
    try {
      await UowOrder.where({ Id: 1 }).populate('Items').first();
    } finally {
      DI.unregister(OrderLoadHook);
    }

    expect(CALLS).to.deep.eq(['item:afterLoad:select', 'order:afterLoad:1']);
  });

  it('runs afterLoad for each row of a stream batch before the batch is yielded', async () => {
    for (const sku of ['a', 'b', 'c']) await PathItem.insert({ Sku: sku, order_id: 1 });

    for await (const item of PathItem.query().order('Id', SortOrder.ASC).stream({ batchSize: 2 })) CALLS.push(`yielded:${item.Sku}`);

    expect(CALLS).to.deep.eq(['afterLoad:select:a:false', 'afterLoad:select:b:false', 'yielded:a', 'yielded:b', 'afterLoad:select:c:false', 'yielded:c']);
  });

  it('fails the select when an afterLoad hook throws', async () => {
    await PathItem.insert({ Sku: 'a', order_id: 1 });
    failAfterLoad = true;

    await expect(Promise.resolve(PathItem.where('Sku', 'a'))).to.be.rejectedWith('afterLoad failed');
  });

  it('runs afterLoad when getOrCreate() finds the row', async () => {
    await PathItem.create({ Sku: 'g' });
    await PathItem.create({ Sku: 'c' });
    CALLS.length = 0;

    await PathItem.getOrCreate(null, { Sku: 'x' });

    // getOrCreate() orders by key, descending (_prepareOrderBy in model.ts): it finds the newest row.
    expect(CALLS).to.deep.eq(['afterLoad:select:c:false']);
  });
});
