import { DI } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, rows, UowClient, UowOrder, UowOrderItem } from './uowFixture.js';

describe('sqlite: save() after a query that populated a @BelongsTo', function () {
  this.timeout(10000);

  before(() => registerUowConnection());
  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'client' });
    await UowOrder.insert([{ Total: 1, client_id: 1 }]);
    await UowOrderItem.insert([
      { Sku: 'A', Qty: 1, order_id: 1 },
      { Sku: 'B', Qty: 1, order_id: 1 },
    ]);
  });
  afterEach(() => DI.clearCache());

  const load = () =>
    UowOrderItem.where({ Id: 1 })
      .populate('Order', function () {
        this.populate('Client');
        this.populate('Items');
      })
      .firstOrFail();

  it('the target is a loaded model without changes', async () => {
    const order = (await load()).Order.Value;

    expect(order.IsNew).to.eq(false);
    expect(order.IsDirty).to.eq(false);
    expect(order.Client.Value!.IsNew).to.eq(false);
  });

  it('save() of the unchanged row writes nothing', async () => {
    const item = await load();
    const { statements, restore } = captureStatements();

    try {
      await item.save();
    } finally {
      restore();
    }

    expect(statements.map((s) => s.expression)).to.deep.eq([]);
  });

  it('save() updates a changed target, also one populated under another', async () => {
    const item = await load();
    item.Order.Value.Total = 5;
    item.Order.Value.Client.Value!.Name = 'renamed';

    await item.save();

    expect((await rows<UowOrder>('uow_order')).map((r) => r.Total)).to.deep.eq([5]);
    expect((await rows<UowClient>('uow_client')).map((r) => r.Name)).to.deep.eq(['renamed']);
  });

  it('save() deletes a row removed from a list of the target', async () => {
    const item = await load();
    item.Order.Value.Items.remove((i) => i.Sku === 'B');

    await item.save();

    expect((await rows<UowOrderItem>('uow_order_item')).map((r) => r.Sku)).to.deep.eq(['A']);
  });
});
