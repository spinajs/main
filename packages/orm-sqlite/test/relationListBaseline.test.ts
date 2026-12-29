import { DI } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, rows, UowOrder, UowOrderItem, UowTag } from './uowFixture.js';

describe('sqlite: save() after sync() or update() of a loaded list', function () {
  this.timeout(10000);

  const items = async () => (await rows<UowOrderItem>('uow_order_item')).map((r) => r.Sku);
  const links = async () => (await rows<{ tag_id: number }>('uow_order_tag')).map((r) => r.tag_id);

  let order: UowOrder;
  before(() => registerUowConnection());
  beforeEach(async () => {
    await bootUow();
    await UowOrder.insert({ Total: 1 });
    await UowOrderItem.insert([
      { Sku: 'A', Qty: 1, order_id: 1 },
      { Sku: 'B', Qty: 1, order_id: 1 },
    ]);
    await UowTag.insert({ Name: 'tag' });
    order = await UowOrder.where({ Id: 1 }).populate('Items').populate('Tags').firstOrFail();
  });
  afterEach(() => DI.clearCache());

  for (const write of ['sync', 'update'] as const) {
    it(`deletes a row that ${write}() added and that was removed later`, async () => {
      const item = new UowOrderItem({ Sku: 'N', Qty: 1 });
      order.Items.add(item);
      await order.Items[write]();
      order.Items.remove(item);

      await order.save();

      expect(await items()).to.deep.eq(['A', 'B']);
    });

    it(`does not insert a link again that ${write}() inserted`, async () => {
      order.Tags.add(await UowTag.where({ Id: 1 }).firstOrFail());
      await order.Tags[write]();

      await order.save();

      expect(await links()).to.deep.eq([1]);
    });

    it(`deletes a link that ${write}() inserted and that was removed later`, async () => {
      const tag = await UowTag.where({ Id: 1 }).firstOrFail();
      order.Tags.add(tag);
      await order.Tags[write]();
      order.Tags.remove(tag);

      await order.save();

      expect(await links()).to.deep.eq([]);
    });
  }

  it('deletes a row removed before update(), which does not delete it', async () => {
    order.Items.remove((i) => i.Sku === 'A');
    await order.Items.update();
    expect(await items()).to.deep.eq(['A', 'B']);

    await order.save();

    expect(await items()).to.deep.eq(['B']);
  });

  it('writes nothing for a row that sync() deleted', async () => {
    order.Items.remove((i) => i.Sku === 'A');
    await order.Items.sync();
    const { statements, restore } = captureStatements();

    try {
      await order.save();
    } finally {
      restore();
    }

    expect(statements.map((s) => s.expression)).to.deep.eq([]);
  });
});
