import { DI } from '@spinajs/di';
import { OrmException, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, rows, UowOrder, UowOrderItem } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select && s.context !== QueryContext.Transaction).map((s) => [s.expression, s.bindings]);

/** The writes `fn` sends, and whether it rejected. */
async function attempt(fn: () => Promise<unknown>) {
  const capture = captureStatements();
  try {
    await fn();
    return { rejected: false, writes: writes(capture.statements) };
  } catch {
    return { rejected: true, writes: writes(capture.statements) };
  } finally {
    capture.restore();
  }
}

const items = async () => (await rows<{ Id: number; Sku: string; Qty: number; order_id: number }>('uow_order_item')).map((r) => `${r.Id}:${r.Sku}:${r.Qty}:${r.order_id}`).sort();

describe('OneToManyRelationList.update(): what it writes per member', function () {
  this.timeout(10000);

  before(() => registerUowConnection());
  beforeEach(async () => {
    await bootUow();
    await UowOrder.insert([{ Total: 10 }, { Total: 20 }]);
    await UowOrderItem.insert([
      { Sku: 'A', Qty: 1, order_id: 1 },
      { Sku: 'B', Qty: 2, order_id: 1 },
      { Sku: 'C', Qty: 3, order_id: 2 },
    ]);
  });
  afterEach(() => DI.clearCache());

  const order = (id: number) => UowOrder.where({ Id: id }).populate('Items').first();

  it('a new member: a plain insert', async () => {
    const o = await order(1);
    o.Items.add(new UowOrderItem({ Sku: 'N', Qty: 4 }));
    const out = await attempt(() => o.Items.update());
    expect(out).to.deep.eq({ rejected: false, writes: [['INSERT INTO `uow_order_item` (`Sku`,`Qty`,`order_id`) VALUES (?,?,?)  RETURNING `Id`', ['N', 4, 1]]] });
    expect(await items()).to.deep.eq(['1:A:1:1', '2:B:2:1', '3:C:3:2', '4:N:4:1']);
  });

  it('a loaded member that changed: an update of the changed columns', async () => {
    const o = await order(1);
    o.Items.find((i) => i.Sku === 'A')!.Qty = 9;
    const out = await attempt(() => o.Items.update());
    expect(out).to.deep.eq({ rejected: false, writes: [['UPDATE `uow_order_item` SET `Qty` = ? WHERE `Id` = ?', [9, 1]]] });
    expect(await items()).to.deep.eq(['1:A:9:1', '2:B:2:1', '3:C:3:2']);
  });

  it('a loaded member moved from another owner: an update of its foreign key', async () => {
    const o = await order(1);
    o.Items.add(await UowOrderItem.where({ Id: 3 }).first());
    const out = await attempt(() => o.Items.update());
    expect(out).to.deep.eq({ rejected: false, writes: [['UPDATE `uow_order_item` SET `order_id` = ? WHERE `Id` = ?', [1, 3]]] });
    expect(await items()).to.deep.eq(['1:A:1:1', '2:B:2:1', '3:C:3:1']);
  });

  it('a loaded member that did not change, and a removed member: nothing', async () => {
    const o = await order(1);
    o.Items.remove((i) => i.Sku === 'B');
    const out = await attempt(() => o.Items.update());
    expect(out).to.deep.eq({ rejected: false, writes: [] });
    expect(await items()).to.deep.eq(['1:A:1:1', '2:B:2:1', '3:C:3:2']);
  });

  it("a new member that carries another owner's key: refused, nothing of the call is written", async () => {
    for (const write of ['update', 'sync'] as const) {
      const o = await order(1);
      o.Items.add(new UowOrderItem({ Sku: 'N', Qty: 4 }));
      o.Items.add(new UowOrderItem({ Id: 3, Sku: 'X', Qty: 7 }));
      await expect(o.Items[write]()).to.be.rejectedWith(OrmException, 'UowOrderItem 3 belongs to another owner');
      expect(await items()).to.deep.eq(['1:A:1:1', '2:B:2:1', '3:C:3:2']);
    }
  });

  it("a new member that carries the key of the owner's own row: an upsert of that row", async () => {
    const o = await order(1);
    o.Items.set([new UowOrderItem({ Id: 1, Sku: 'X', Qty: 7 })]);
    await o.Items.sync();
    expect(await items()).to.deep.eq(['1:X:7:1', '3:C:3:2']);
  });

  it('a new member that carries the key of a row without an owner: an upsert of that row', async () => {
    await UowOrderItem.insert({ Id: 4, Sku: 'D', Qty: 1 });
    const o = await order(1);
    o.Items.add(new UowOrderItem({ Id: 4, Sku: 'X', Qty: 7 }));
    await o.Items.update();
    expect(await items()).to.deep.eq(['1:A:1:1', '2:B:2:1', '3:C:3:2', '4:X:7:1']);
  });

  it('a new member that carries a key no row has: an upsert that inserts', async () => {
    const o = await order(1);
    o.Items.add(new UowOrderItem({ Id: 9, Sku: 'X', Qty: 7 }));
    const out = await attempt(() => o.Items.update());
    expect(out).to.deep.eq({ rejected: false, writes: [['INSERT INTO `uow_order_item` (`Id`,`Sku`,`Qty`,`order_id`) VALUES (?,?,?,?) ON CONFLICT(`Id`) DO UPDATE SET `Sku` = excluded.`Sku`,`Qty` = excluded.`Qty`,`order_id` = excluded.`order_id` RETURNING *;', [9, 'X', 7, 1]]] });
  });
});
