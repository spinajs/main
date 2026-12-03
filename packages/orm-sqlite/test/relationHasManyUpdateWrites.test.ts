import { DI } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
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

  // Pinned so the follow-up flips it; not wanted behaviour. A partly set composite key counts as no key (hasKey()).
  it("KNOWN DEFECT: a new member that carries another owner's key takes over that row (follow-up v4-td-03h)", async () => {
    const o = await order(1);
    o.Items.add(new UowOrderItem({ Id: 3, Sku: 'X', Qty: 7 }));
    const out = await attempt(() => o.Items.update());
    expect(out).to.deep.eq({
      rejected: false,
      writes: [['INSERT INTO `uow_order_item` (`Id`,`Sku`,`Qty`,`order_id`) VALUES (?,?,?,?) ON CONFLICT(`Id`) DO UPDATE SET `Sku` = excluded.`Sku`,`Qty` = excluded.`Qty`,`order_id` = excluded.`order_id` RETURNING *;', [3, 'X', 7, 1]]],
    });
    expect(await items()).to.deep.eq(['1:A:1:1', '2:B:2:1', '3:X:7:1']);
  });
});
