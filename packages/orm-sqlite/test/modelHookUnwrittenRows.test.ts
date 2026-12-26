import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { AfterDelete, AfterInsert, AfterLoad, AfterUpdate, Archived, BeforeDelete, BeforeInsert, BeforeUpdate, Connection, InsertBehaviour, Model, ModelBase, ModelHook, Primary, SoftDelete } from '@spinajs/orm';
import type { ModelRowContext, OrmDriver } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import sinon from 'sinon';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection } from './uowFixture.js';

chai.use(chaiAsPromised);
const { expect } = chai;

const CALLS: string[] = [];
const TX = { on: false };
const UNDO = { on: false };

@Connection('sqlite')
@Model('unwritten_item')
class UnwrittenItem extends ModelBase<UnwrittenItem> {
  @Primary()
  public Id: number;

  public Sku: string;

  @Archived()
  public ArchivedAt: DateTime;

  @BeforeInsert() public beforeInsert(): void {
    CALLS.push('beforeInsert');
  }

  @AfterInsert() public afterInsert(): void {
    CALLS.push('afterInsert');
  }

  @BeforeUpdate() public beforeUpdate(ctx: ModelRowContext): void {
    CALLS.push(`beforeUpdate:${ctx.operation}`);
    if (UNDO.on) this.Sku = 'a';
  }

  @AfterUpdate() public afterUpdate(ctx: ModelRowContext): void {
    CALLS.push(`afterUpdate:${ctx.operation}`);
  }

  @BeforeDelete() public beforeDelete(): void {
    CALLS.push('beforeDelete');
  }

  @AfterDelete() public afterDelete(): void {
    CALLS.push('afterDelete');
  }

  @AfterLoad() public afterLoad(): void {
    CALLS.push('afterLoad');
  }
}

@Connection('sqlite')
@Model('unwritten_soft')
class UnwrittenSoft extends ModelBase<UnwrittenSoft> {
  @Primary()
  public Id: number;

  public Sku: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @AfterDelete() public afterDelete(ctx: ModelRowContext): void {
    CALLS.push(`afterDelete:${ctx.operation}`);
  }
}

@Connection('sqlite')
@Model('unwritten_code')
class UnwrittenCode extends ModelBase<UnwrittenCode> {
  @Primary({ generated: 'assigned' })
  public Code: string;

  @AfterInsert() public afterInsert(): void {
    CALLS.push('afterInsert');
  }
}

/** An app-wide hook that asks for a transaction while the test says so. */
class InTransaction extends ModelHook {
  public appliesTo(model: Class<ModelBase>): boolean {
    return model === UnwrittenItem;
  }

  public transactional(): boolean {
    return TX.on;
  }

  public afterUpdate(): void {
    CALLS.push('app:afterUpdate');
  }
}

function sqlite(): OrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return driver;
}

/** A loaded model whose row another writer deleted since. */
async function gone(): Promise<UnwrittenItem> {
  await UnwrittenItem.insert({ Id: 1, Sku: 'a' });
  const item = await UnwrittenItem.where('Id', 1).first();
  await sqlite().del().from('unwritten_item').where(true);
  CALLS.length = 0;
  return item;
}

function setUp(): void {
  before(() => {
    registerUowConnection();
    DI.register(InTransaction).as(ModelHook);
  });

  after(() => DI.unregister(InTransaction));

  beforeEach(async () => {
    CALLS.length = 0;
    TX.on = false;
    UNDO.on = false;
    await bootUow();
    await sqlite()
      .schema()
      .createTable('unwritten_item', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Sku');
        t.dateTime('ArchivedAt');
      });
    await sqlite()
      .schema()
      .createTable('unwritten_soft', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Sku');
        t.dateTime('DeletedAt');
      });
    await sqlite()
      .schema()
      .createTable('unwritten_code', (t) => {
        t.string('Code').primaryKey();
      });
    await db().reloadTableInfo();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });
}

describe('after hooks of a row no statement wrote (sqlite)', function () {
  this.timeout(20000);
  setUp();

  it('update() of a row that is gone runs the before hooks and no after hook', async () => {
    const item = await gone();
    item.Sku = 'b';

    expect(await item.update()).to.deep.include({ RowsAffected: 0 });

    expect(CALLS).to.deep.eq(['beforeUpdate:update']);
  });

  it('archive() of a row that is gone runs no after hook', async () => {
    const item = await gone();

    expect(await item.archive()).to.deep.include({ RowsAffected: 0 });

    expect(CALLS).to.deep.eq(['beforeUpdate:archive']);
  });

  it('save() of a row that is gone runs no after hook', async () => {
    const item = await gone();
    item.Sku = 'b';

    await item.save();

    expect(CALLS).to.deep.eq(['beforeUpdate:update']);
  });

  it('destroy() of a row that is gone runs no after hook', async () => {
    const item = await gone();

    expect(await item.destroy()).to.deep.include({ RowsAffected: 0 });

    expect(CALLS).to.deep.eq(['beforeDelete']);
  });

  it('a soft destroy() of a row that is gone runs no after hook', async () => {
    await UnwrittenSoft.insert({ Id: 1, Sku: 'a' });
    const item = await UnwrittenSoft.where('Id', 1).first();
    await sqlite().del().from('unwritten_soft').where(true);

    expect(await item.destroy()).to.deep.include({ RowsAffected: 0 });

    expect(CALLS).to.deep.eq([]);
  });

  for (const kind of ['instance', 'static'] as const) {
    it(`${kind} insert(InsertOrIgnore) of a duplicate runs no after hook`, async () => {
      await UnwrittenItem.insert({ Id: 1, Sku: 'a' });
      const duplicate = new UnwrittenItem({ Id: 1, Sku: 'b' });

      const result = kind === 'instance' ? await duplicate.insert(InsertBehaviour.InsertOrIgnore) : await UnwrittenItem.insert(duplicate, InsertBehaviour.InsertOrIgnore);

      expect(result).to.deep.include({ RowsAffected: 0 });
      expect(CALLS).to.deep.eq(['beforeInsert']);
    });
  }

  it('an upsert that updates the row runs afterInsert; one that leaves it as it is (only a key) does not', async () => {
    await UnwrittenItem.insert({ Id: 1, Sku: 'a' });
    await new UnwrittenItem({ Id: 1, Sku: 'b' }).insert(InsertBehaviour.InsertOrUpdate);
    expect(CALLS).to.deep.eq(['beforeInsert', 'afterInsert']);

    await new UnwrittenCode({ Code: 'k' }).insert();
    CALLS.length = 0;
    await new UnwrittenCode({ Code: 'k' }).insert(InsertBehaviour.InsertOrUpdate);
    expect(CALLS).to.deep.eq([]);
  });

  for (const write of ['update', 'save'] as const) {
    it(`${write}() runs no after hook when a before hook undid the change and no statement went out`, async () => {
      await UnwrittenItem.insert({ Id: 1, Sku: 'a' });
      const item = await UnwrittenItem.where('Id', 1).first();
      CALLS.length = 0;
      UNDO.on = true;
      item.Sku = 'b';

      // eslint-disable-next-line security/detect-object-injection
      await item[write]();

      expect(CALLS).to.deep.eq(['beforeUpdate:update']);
    });
  }

  it('runs every after hook when the driver reports no row count', async () => {
    const item = await gone();
    item.Sku = 'b';
    const stub = sinon.stub(SqliteOrmDriver.prototype, 'executeOnDb');
    stub.callThrough();
    stub.withArgs(sinon.match(/^UPDATE/)).resolves({ RowsAffected: 'unknown' });

    await item.update();

    expect(CALLS).to.deep.eq(['beforeUpdate:update', 'app:afterUpdate', 'afterUpdate:update']);
  });

  for (const kind of ['instance', 'static', 'save'] as const) {
    it(`runs afterInsert of ${kind === 'save' ? 'save()' : `${kind} insert()`} when the driver reports no row count`, async () => {
      const stub = sinon.stub(SqliteOrmDriver.prototype, 'executeOnDb');
      stub.callThrough();
      stub.withArgs(sinon.match(/^INSERT/)).resolves({ LastInsertId: 1, Returning: [{ Id: 1 }] });
      const item = new UnwrittenItem({ Sku: 'a' });

      if (kind === 'instance') await item.insert();
      else if (kind === 'static') await UnwrittenItem.insert(item);
      else await item.save();

      expect(CALLS).to.deep.eq(['beforeInsert', 'afterInsert']);
    });
  }

  it('runs afterInsert of a static insert split into several statements when none reports a row count', async () => {
    sinon.stub(sqlite(), 'MaxInsertRows').value(1);
    const stub = sinon.stub(SqliteOrmDriver.prototype, 'executeOnDb');
    stub.callThrough();
    stub.withArgs(sinon.match(/^INSERT/)).resolves({ LastInsertId: 1 });

    await UnwrittenItem.insert([new UnwrittenItem({ Id: 1, Sku: 'a' }), new UnwrittenItem({ Id: 2, Sku: 'b' })]);

    expect(stub.args.filter(([sql]) => sql.startsWith('INSERT'))).to.have.length(2);
    expect(CALLS).to.deep.eq(['beforeInsert', 'beforeInsert', 'afterInsert', 'afterInsert']);
  });

  it('commits the transaction a hook asked for, without an error, when the row is gone', async () => {
    const item = await gone();
    TX.on = true;
    item.Sku = 'b';
    const transaction = sinon.spy(sqlite(), 'transaction');

    expect(await item.update()).to.deep.include({ RowsAffected: 0 });

    expect(transaction.callCount).to.eq(1);
    expect(CALLS).to.deep.eq(['beforeUpdate:update']);
  });

  it('still runs afterLoad and the after hooks of a written row', async () => {
    await UnwrittenItem.insert({ Id: 1, Sku: 'a' });
    const item = await UnwrittenItem.where('Id', 1).first();
    item.Sku = 'b';
    await item.update();
    await item.destroy();

    expect(CALLS).to.deep.eq(['afterLoad', 'beforeUpdate:update', 'app:afterUpdate', 'afterUpdate:update', 'beforeDelete', 'afterDelete']);
  });
});

describe('an instance after a write that reached no row (sqlite)', function () {
  this.timeout(20000);
  setUp();

  it('update() keeps every change, and a retry writes it once the row is back', async () => {
    const item = await gone();
    item.Sku = 'b';

    await item.update();
    expect(item.changeSet().map((c) => c.Column)).to.include('Sku');

    await UnwrittenItem.insert({ Id: 1, Sku: 'a' });
    expect(await item.update()).to.deep.include({ RowsAffected: 1 });
    expect(item.IsDirty).to.eq(false);
  });

  it('archive() puts the archived-at column back', async () => {
    const item = await gone();

    await item.archive();

    expect(item.ArchivedAt).to.eq(null);
  });

  it('a soft destroy() leaves the deleted-at column as it was', async () => {
    await UnwrittenSoft.insert({ Id: 1, Sku: 'a' });
    const item = await UnwrittenSoft.where('Id', 1).first();
    await sqlite().del().from('unwritten_soft').where(true);

    await item.destroy();

    expect(item.DeletedAt).to.eq(null);
    expect(item.IsDirty).to.eq(false);
  });

  it('save() does not count the row in Updated and keeps the change', async () => {
    const item = await gone();
    item.Sku = 'b';

    expect((await item.save()).Updated).to.eq(0);
    expect(item.changeSet().map((c) => c.Column)).to.include('Sku');
  });

  it('a result without a count re-baselines and counts as before', async () => {
    const item = await gone();
    item.Sku = 'b';
    const stub = sinon.stub(SqliteOrmDriver.prototype, 'executeOnDb');
    stub.callThrough();
    stub.withArgs(sinon.match(/^UPDATE/)).resolves({ RowsAffected: 'unknown' });

    expect((await item.save()).Updated).to.eq(1);
    expect(item.IsDirty).to.eq(false);
  });
});
