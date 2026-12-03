import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { extractModelDescriptor } from '@spinajs/orm';
import type { ICompilerOutput } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, registerUowConnection, UowClient, UowOrder, UowOrderItem } from './uowFixture.js';

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

const skus = (rows: UowOrderItem[]) => rows.map((r) => r.Sku);

describe('where connectors on models', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
    await UowOrder.insert({ Total: 20, client_id: 1 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
    await UowOrderItem.insert({ Sku: 'B', Qty: 2, order_id: 2 });
  });

  afterEach(() => DI.clearCache());

  it('a where added after orWhere(null) is ANDed, as a confining middleware relies on', async () => {
    const query = UowOrderItem.where('Sku', 'A').orWhere(null);
    query.where('Qty', 99);

    expect(skus(await query)).to.deep.equal([]);
  });

  it('orWhere with an object matches the rows that meet every key of it', async () => {
    expect(skus(await UowOrderItem.where('Sku', 'NOPE').orWhere({ Sku: 'B', Qty: 2 }).order('Id'))).to.deep.equal(['B']);
  });

  it('orWhere with a relation name ORs its foreign key', () => {
    expect(sql(UowOrderItem.where('Sku', 'A').orWhere('Order', 2))).to.match(/ WHERE `Sku` = \? OR `order_id` = \?$/);
  });

  it('orWhere with an object holding an aggregate key is refused, not compiled without that key', () => {
    const total = extractModelDescriptor(UowOrder)!.Columns.find((c) => c.Name === 'Total')!;
    total.Aggregate = true;
    try {
      const query = UowOrder.where('Id', 1).orWhere({ client_id: 1, Total: 10 });

      expect(() => query.toDB()).to.throw(InvalidArgument, 'a where group cannot hold an aggregate column condition');
    } finally {
      total.Aggregate = false;
    }
  });

  it('orWhere on a relation column throws and adds nothing', () => {
    const query = UowOrderItem.where('Sku', 'A');

    expect(() => query.orWhere('Order.Total', 10)).to.throw(InvalidArgument, 'orWhere(): relation column Order.Total cannot be ORed');
    expect(sql(query.where('Qty', 1))).to.contain('WHERE `Sku` = ? AND `Qty` = ?');
  });

  it('a relation column inside a group throws InvalidArgument, not a TypeError', () => {
    expect(() =>
      UowOrderItem.where(function () {
        this.where('Order.Total', 10);
      }),
    ).to.throw(InvalidArgument, 'relation column Order.Total can be used only at the top of a select');
  });

  it('a relation column on an update throws InvalidArgument', () => {
    expect(() => UowOrderItem.update({ Qty: 5 }).where('Order.Total', 10)).to.throw(InvalidArgument, 'relation column Order.Total can be used only at the top of a select');
  });

  it('a top-level relation column on a select still populates and filters', async () => {
    const rows = await UowOrderItem.where('Order.Total', 20);

    expect(skus(rows)).to.deep.equal(['B']);
    expect(rows[0].Order.Value!.Total).to.eq(20);
  });
});
