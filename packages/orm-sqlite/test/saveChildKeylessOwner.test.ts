import { DI } from '@spinajs/di';
import { OrmException, QueryContext } from '@spinajs/orm';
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

const item = (Id: number, order_id: number | null) => loaded(new UowOrderItem({ Id, Sku: `item ${Id}`, Qty: 1, order_id: order_id ?? undefined }));

/** A loaded order with its Items marked populated with the given members, then its key set as given. */
function order(key: number | null, members: UowOrderItem[] = []): UowOrder {
  const o = loaded(new UowOrder({ Id: 1, Total: 10, client_id: 1 }));
  for (const m of members) o.Items.push(m);
  o.Items.Populated = true;
  o.snapshotRelation('Items');
  Reflect.set(o, 'Id', key);
  return o;
}

const message = (write: string, relation: string, owner: string, column: string) => `${write} of relation ${relation} of ${owner} needs the owner's key value (${column})`;
const ORPHAN = { Id: 2, Sku: 'item 2', Qty: 1, order_id: null };

describe("sqlite: save() of a child keyed by an owner without its key is refused", function () {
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
    await run("INSERT INTO uow_order_item (Id, Sku, Qty, order_id) VALUES (1, 'item 1', 1, 1), (2, 'item 2', 1, NULL), (3, 'item 3', 1, 0)");
    await run("INSERT INTO uow_alt_target (Id, Code, Label) VALUES (1, NULL, 'no code')");
  });

  after(() => {
    DI.clearCache();
  });

  describe('refused before the statement', () => {
    it('a new child of a has-many whose owner has no key (H3), which was stored with order_id NULL', async () => {
      const owner = order(null);
      owner.Items.push(new UowOrderItem({ Sku: 'new', Qty: 1 }));

      const out = await attempt(() => owner.save());

      expect({ resolved: out.error === undefined, written: out.writes }).to.deep.eq({ resolved: false, written: [] });
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert', 'Items', 'UowOrder', 'order_id'));
      expect(await rowsOf('uow_order_item')).to.have.length(3).and.deep.include(ORPHAN);
    });

    it('a new child next to a kept one, the owner populated before its key was set to null (H1)', async () => {
      const owner = order(null, [item(1, 1)]);
      owner.Items.push(new UowOrderItem({ Sku: 'new', Qty: 1 }));

      const out = await attempt(() => owner.save());

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert', 'Items', 'UowOrder', 'order_id'));
      expect(out.writes).to.deep.eq([]);
      expect(await rowsOf('uow_order_item')).to.have.length(3);
    });

    it('a kept child of a has-many whose owner key was set to null', async () => {
      const owner = order(null, [item(1, 1)]);

      const out = await attempt(() => owner.save());

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update', 'Items', 'UowOrder', 'order_id'));
      expect(out.writes).to.deep.eq([]);
      expect((await rowsOf('uow_order_item'))[0]).to.deep.eq({ Id: 1, Sku: 'item 1', Qty: 1, order_id: 1 });
    });

    it('a new child whose belongs-to points at an owner without its key, which was stored with order_id NULL', async () => {
      const child = new UowOrderItem({ Sku: 'new', Qty: 1 });
      child.Order.Value = order(null);

      const out = await attempt(() => child.save());

      expect({ resolved: out.error === undefined, written: out.writes }).to.deep.eq({ resolved: false, written: [] });
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert', 'Order', 'UowOrderItem', 'order_id'));
    });

    it('a belongs-to joined on a non-key column whose value is null, which was stored with target_code NULL', async () => {
      const owner = new UowAltOwner({});
      const target = loaded(new UowAltTarget({ Id: 1, Label: 'no code' }));
      Reflect.set(target, 'Code', null);
      owner.Target.Value = target;

      const out = await attempt(() => owner.save());

      expect({ resolved: out.error === undefined, written: out.writes }).to.deep.eq({ resolved: false, written: [] });
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert', 'Target', 'UowAltOwner', 'target_code'));
      expect(await rowsOf('uow_alt_owner')).to.deep.eq([]);
    });
  });

  describe('as before', () => {
    it('save() of a new owner inserts it first, then the child with its key', async () => {
      const owner = new UowOrder({ Total: 7, client_id: 1 });
      owner.Items.add(new UowOrderItem({ Sku: 'new', Qty: 1 }));

      const out = await attempt(() => owner.save());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([
        ['INSERT INTO `uow_order` (`Total`,`client_id`) VALUES (?,?)  RETURNING `Id`', [7, 1]],
        ['INSERT INTO `uow_order_item` (`Sku`,`Qty`,`order_id`) VALUES (?,?,?)  RETURNING `Id`', ['new', 1, owner.Id]],
      ]);
    });

    it('a new child of order 0 is stored with order_id 0', async () => {
      const owner = order(0);
      owner.Items.push(new UowOrderItem({ Sku: 'new', Qty: 1 }));

      const out = await attempt(() => owner.save());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['INSERT INTO `uow_order_item` (`Sku`,`Qty`,`order_id`) VALUES (?,?,?)  RETURNING `Id`', ['new', 1, 0]]]);
    });

    it('a child re-parented to a keyed owner is updated to it', async () => {
      const owner = order(1);
      owner.Items.push(item(3, 0));

      const out = await attempt(() => owner.save());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['UPDATE `uow_order_item` SET `order_id` = ? WHERE `Id` = ?', [1, 3]]]);
    });

    it('a child detached on purpose (relation cleared, key null) is updated to NULL', async () => {
      const child = item(1, 1);
      child.Order.Value = null;
      Reflect.set(child, 'order_id', null);

      const out = await attempt(() => child.save());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['UPDATE `uow_order_item` SET `order_id` = ? WHERE `Id` = ?', [null, 1]]]);
    });

    it('a child without a belongs-to value is inserted without a key', async () => {
      const out = await attempt(() => new UowOrderItem({ Sku: 'free', Qty: 1 }).save());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['INSERT INTO `uow_order_item` (`Sku`,`Qty`) VALUES (?,?)  RETURNING `Id`', ['free', 1]]]);
    });

    it('a belongs-to to a new owner inserts the owner first', async () => {
      const child = new UowOrderItem({ Sku: 'new', Qty: 1 });
      child.Order.Value = new UowOrder({ Total: 3, client_id: 1 });

      const out = await attempt(() => child.save());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.have.length(2);
      expect(out.writes[1]).to.deep.eq(['INSERT INTO `uow_order_item` (`Sku`,`Qty`,`order_id`) VALUES (?,?,?)  RETURNING `Id`', ['new', 1, child.Order.Value.Id]]);
    });

    it('a deferred self-reference is written by follow-up updates', async () => {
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
