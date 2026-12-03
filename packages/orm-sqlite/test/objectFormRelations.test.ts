import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { ICompilerOutput } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, registerUowConnection, UowClient, UowOrder, UowOrderItem } from './uowFixture.js';

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

const skus = (items: UowOrderItem[]) => items.map((r) => r.Sku);
const totals = (orders: UowOrder[]) => orders.map((o) => o.Total);

describe('object form with relation keys', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowClient.insert({ Name: 'globex' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
    await UowOrder.insert({ Total: 20, client_id: 2 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
    await UowOrderItem.insert({ Sku: 'B', Qty: 1, order_id: 2 });
  });

  afterEach(() => DI.clearCache());

  it('a to-one key with an object of conditions is an EXISTS', async () => {
    const query = () => UowOrderItem.where({ Order: { Total: 10 } }).order('Id');

    expect(sql(query())).to.contain('WHERE ( `order_id` IS NOT NULL AND EXISTS ( SELECT * FROM `uow_order` as `uow_order_exists` WHERE `uow_order_exists`.`Total` = ? AND `uow_order_exists`.`Id` = `uow_order_item`.`order_id` ) )');
    expect(skus(await query())).to.deep.equal(['A']);
  });

  it('nested relation objects nest the EXISTS', async () => {
    expect(skus(await UowOrderItem.where({ Order: { Client: { Name: 'globex' } } }))).to.deep.equal(['B']);
  });

  it('a to-many key with a list matches a parent with a related row meeting any element', async () => {
    expect(totals(await UowOrder.where({ Items: [{ Sku: 'B' }, { Sku: 'Z' }] }).order('Id'))).to.deep.equal([20]);
    expect(totals(await UowOrder.where({ Items: [] }))).to.deep.equal([]);
  });

  it('orWhere with a relation object ORs the EXISTS', async () => {
    expect(skus(await UowOrderItem.where('Sku', 'NOPE').orWhere({ Order: { Total: 20 } }).order('Id'))).to.deep.equal(['B']);
  });

  it('a key still compares the foreign key', async () => {
    expect(skus(await UowOrderItem.where({ Order: 1 }))).to.deep.equal(['A']);
  });

  it('a to-many list of anything but objects throws', () => {
    const list: object = { Items: [5] };

    expect(() => UowOrder.query().where(list)).to.throw(InvalidArgument, 'where(): Items takes objects of conditions on UowOrderItem');
  });
});
