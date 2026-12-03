import { DI } from '@spinajs/di';
import { InsertBehaviour, OrmException, QueryContext } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, UowAltOwner, UowAltTarget, UowNode, UowOrder, UowOrderItem } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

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

/** Target 1, whose join column `Code` is NULL. */
function codeless(): UowAltTarget {
  const target = loaded(new UowAltTarget({ Id: 1, Label: 'no code' }));
  Reflect.set(target, 'Code', null);
  return target;
}

const item1 = () => loaded(new UowOrderItem({ Id: 1, Sku: 'item 1', Qty: 1, order_id: 1 }));
const unsavedOrder = () => new UowOrder({ Total: 3, client_id: 1 });
const message = (write: string, relation: string, model: string, column: string) => `${write} of relation ${relation} of ${model} needs the owner's key value (${column})`;

describe("sqlite: insert() and update() of a model whose belongs-to holds a target without its key are refused", function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
  });

  beforeEach(async () => {
    for (const table of ['uow_order_item', 'uow_order', 'uow_client', 'uow_node', 'uow_alt_owner', 'uow_alt_target']) {
      await run(`DELETE FROM ${table}`);
    }
    await run("INSERT INTO uow_client (Id, Name) VALUES (1, 'c')");
    await run('INSERT INTO uow_order (Id, Total, client_id) VALUES (0, 0, 1), (1, 10, 1)');
    await run("INSERT INTO uow_order_item (Id, Sku, Qty, order_id) VALUES (1, 'item 1', 1, 1)");
    await run("INSERT INTO uow_alt_target (Id, Code, Label) VALUES (1, NULL, 'no code'), (2, 'c2', 'two')");
    await run("INSERT INTO uow_alt_owner (Id, target_code) VALUES (1, 'c2')");
  });

  after(() => {
    DI.clearCache();
  });

  describe('refused before the statement', () => {
    it('update() pointing a loaded model at a target whose join column is null (B1), which cleared the link', async () => {
      const owner = loaded(new UowAltOwner({ Id: 1, target_code: 'c2' }));
      owner.Target.Value = codeless();

      const out = await attempt(() => owner.update());

      expect({ resolved: out.error === undefined, stored: (await rowsOf('uow_alt_owner'))[0]?.target_code }).to.deep.eq({ resolved: false, stored: 'c2' });
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update', 'Target', 'UowAltOwner', 'target_code'));
      expect(out.writes).to.deep.eq([]);
    });

    it('insert() of a child whose belongs-to holds an unsaved owner, which stored order_id NULL', async () => {
      const child = new UowOrderItem({ Sku: 'new', Qty: 1 });
      child.Order.Value = unsavedOrder();

      const out = await attempt(() => child.insert());

      expect({ resolved: out.error === undefined, rows: (await rowsOf('uow_order_item')).length }).to.deep.eq({ resolved: false, rows: 1 });
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert', 'Order', 'UowOrderItem', 'order_id'));
      expect(out.writes).to.deep.eq([]);
    });

    it('insert(InsertOrUpdate) of the same child, which stored order_id NULL', async () => {
      const child = new UowOrderItem({ Sku: 'new', Qty: 1 });
      child.Order.Value = unsavedOrder();

      const out = await attempt(() => child.insert(InsertBehaviour.InsertOrUpdate));

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert', 'Order', 'UowOrderItem', 'order_id'));
      expect(out.writes).to.deep.eq([]);
    });

    it('insert() of a model whose belongs-to target has a null join column, which stored target_code NULL', async () => {
      const owner = new UowAltOwner({});
      owner.Target.Value = codeless();

      const out = await attempt(() => owner.insert());

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert', 'Target', 'UowAltOwner', 'target_code'));
      expect(out.writes).to.deep.eq([]);
      expect(await rowsOf('uow_alt_owner')).to.have.length(1);
    });

    it('insert() of a model whose belongs-to target has an undefined join column', async () => {
      const owner = new UowAltOwner({});
      const target = codeless();
      Reflect.set(target, 'Code', undefined);
      owner.Target.Value = target;

      const out = await attempt(() => owner.insert());

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert', 'Target', 'UowAltOwner', 'target_code'));
      expect(out.writes).to.deep.eq([]);
      expect(await rowsOf('uow_alt_owner')).to.have.length(1);
    });

    it('SingleRelation.set() of an unsaved owner, which cleared the loaded child\'s key through update()', async () => {
      const child = item1();

      const out = await attempt(() => child.Order.set(unsavedOrder()));

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update', 'Order', 'UowOrderItem', 'order_id'));
      expect(out.writes).to.deep.eq([]);
      expect((await rowsOf('uow_order_item'))[0]?.order_id).to.eq(1);
    });

    it('update() of another column while its belongs-to holds an unsaved owner', async () => {
      const child = loaded(new UowOrderItem({ Id: 1, Sku: 'item 1', Qty: 1, order_id: null }));
      child.Order.Value = unsavedOrder();
      child.Qty = 5;

      const out = await attempt(() => child.update());

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update', 'Order', 'UowOrderItem', 'order_id'));
      expect(out.writes).to.deep.eq([]);
      expect((await rowsOf('uow_order_item'))[0]?.Qty).to.eq(1);
    });
  });

  describe('as before', () => {
    it('a detach through attach(null) writes NULL', async () => {
      const child = item1();
      child.Order.attach(null);

      const out = await attempt(() => child.update());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['UPDATE `uow_order_item` SET `order_id` = ? WHERE `Id` = ?', [null, 1]]]);
    });

    it('a cleared relation with its key set to null writes NULL', async () => {
      const child = item1();
      child.Order.Value = null;
      Reflect.set(child, 'order_id', null);

      const out = await attempt(() => child.update());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['UPDATE `uow_order_item` SET `order_id` = ? WHERE `Id` = ?', [null, 1]]]);
    });

    it('update() with nothing changed resolves without a statement while its belongs-to holds an unsaved owner', async () => {
      const child = loaded(new UowOrderItem({ Id: 1, Sku: 'item 1', Qty: 1, order_id: null }));
      child.Order.Value = unsavedOrder();

      const out = await attempt(() => child.update());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([]);
    });

    it('a target with key 0 writes 0', async () => {
      const child = item1();
      child.Order.Value = loaded(new UowOrder({ Id: 0, Total: 0, client_id: 1 }));

      const out = await attempt(() => child.update());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['UPDATE `uow_order_item` SET `order_id` = ? WHERE `Id` = ?', [0, 1]]]);
    });

    it('a key assigned without a target object is inserted', async () => {
      const out = await attempt(() => new UowOrderItem({ Sku: 'new', Qty: 1, order_id: 1 }).insert());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['INSERT INTO `uow_order_item` (`Sku`,`Qty`,`order_id`) VALUES (?,?,?)  RETURNING `Id`', ['new', 1, 1]]]);
    });

    it('save() of a child with an unsaved owner inserts the owner first', async () => {
      const child = new UowOrderItem({ Sku: 'new', Qty: 1 });
      child.Order.Value = unsavedOrder();

      const out = await attempt(() => child.save());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([
        ['INSERT INTO `uow_order` (`Total`,`client_id`) VALUES (?,?)  RETURNING `Id`', [3, 1]],
        ['INSERT INTO `uow_order_item` (`Sku`,`Qty`,`order_id`) VALUES (?,?,?)  RETURNING `Id`', ['new', 1, child.Order.Value?.Id]],
      ]);
    });

    it('save() of a deferred self-reference writes the keys by follow-up updates', async () => {
      const a = new UowNode({ Name: 'a' });
      const b = new UowNode({ Name: 'b' });
      a.Parent.Value = b;
      b.Parent.Value = a;

      const out = await attempt(() => a.save());

      expect(out.error).to.eq(undefined);
      expect(out.writes.map(([sql]) => sql)).to.deep.eq([
        'INSERT INTO `uow_node` (`Name`) VALUES (?)  RETURNING `Id`',
        'INSERT INTO `uow_node` (`Name`) VALUES (?)  RETURNING `Id`',
        'UPDATE `uow_node` SET `parent_id` = ? WHERE `Id` = ?',
        'UPDATE `uow_node` SET `parent_id` = ? WHERE `Id` = ?',
      ]);
    });
  });
});
