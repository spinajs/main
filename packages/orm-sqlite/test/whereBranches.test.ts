import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { extractModelDescriptor } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, registerUowConnection, rows, UowOrder, UowOrderItem } from './uowFixture.js';

const skus = (items: UowOrderItem[]) => items.map((r) => r.Sku);

/** `Total` compiles as an aggregate (HAVING) column while `test` runs. */
function withAggregateTotal(test: () => void): void {
  const column = extractModelDescriptor(UowOrder)!.Columns.find((c) => c.Name === 'Total')!;
  column.Aggregate = true;
  try {
    test();
  } finally {
    column.Aggregate = false;
  }
}

describe('where branches against sqlite', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await UowOrder.insert({ Total: 10 });
    await UowOrder.insert({ Total: 20 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
    await UowOrderItem.insert({ Sku: 'B', Qty: 1, order_id: 2 });
    await UowOrderItem.insert({ Sku: 'C', Qty: 3, order_id: 2 });
  });

  afterEach(() => DI.clearCache());

  it('whereAny matches a row meeting any branch', async () => {
    const items = await UowOrderItem.query()
      .whereAny({ Sku: 'A' }, function () {
        this.where('Qty', '>', 2);
      })
      .order('Id');

    expect(skus(items)).to.deep.equal(['A', 'C']);
  });

  it('whereNone excludes a row meeting any branch', async () => {
    expect(skus(await UowOrderItem.where('Qty', 1).whereNone({ Sku: 'A' }).order('Id'))).to.deep.equal(['B']);
  });

  it('orWhereAll needs every key of the branch', async () => {
    expect(skus(await UowOrderItem.where('Sku', 'NOPE').orWhereAll({ Qty: 1, order_id: 2 }).order('Id'))).to.deep.equal(['B']);
  });

  it('whereAny with no branch matches no row', async () => {
    expect(skus(await UowOrderItem.query().whereAny())).to.deep.equal([]);
  });

  it('works on an update', async () => {
    await UowOrderItem.update({ Qty: 9 }).whereAny({ Sku: 'A' }, { Sku: 'C' });

    const all = await rows<{ Sku: string; Qty: number }>('uow_order_item');
    expect(all.map((r) => `${r.Sku}${r.Qty}`).sort()).to.deep.equal(['A9', 'B1', 'C9']);
  });

  it('a branch on an aggregate column is refused, not dropped', () => {
    withAggregateTotal(() => {
      for (const query of [UowOrder.query().whereAny({ Total: 10 }, { Total: 20 }), UowOrder.query().whereAll({ client_id: 1 }, { Total: 10 }), UowOrder.query().whereNone({ Total: 10 })]) {
        expect(() => query.toDB()).to.throw(InvalidArgument, 'a where group cannot hold an aggregate column condition');
      }

      expect(() => UowOrder.query().whereAny({ Total: 10 }, { client_id: 1 })).to.throw(InvalidArgument, 'an OR between a WHERE condition and an aggregate (HAVING) condition');
    });
  });
});
