import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { ICompilerOutput } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, registerUowConnection, UowClient, UowNode, UowOrder, UowOrderItem } from './uowFixture.js';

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

  it('an object that walks one table twice nests a sub-query per level', async () => {
    await UowNode.insert({ Name: 'root' });
    await UowNode.insert({ Name: 'child', parent_id: 1 });
    await UowNode.insert({ Name: 'leaf', parent_id: 2 });
    const names = (nodes: UowNode[]) => nodes.map((n) => n.Name).sort();

    expect(names(await UowNode.where({ Parent: { Parent: { Name: 'root' } } }))).to.deep.equal(['leaf']);
    expect(names(await UowNode.query().whereNone({ Parent: { Parent: { Name: 'root' } } }))).to.deep.equal(['child', 'root']);
  });

  it('a model instance under a to-one key compares the foreign key', async () => {
    const [order] = await UowOrder.where('Id', 1);
    expect(sql(UowOrderItem.where({ Order: order }))).to.contain('`order_id` = ?');
    expect(skus(await UowOrderItem.where({ Order: order }))).to.deep.equal(['A']);
  });

  it('a to-many key with one object is not a list of related rows', () => {
    expect(() => UowOrder.where({ Items: { Sku: 'A' } }).toDB()).to.throw(InvalidArgument);
  });

  // WB07-Q1, answer A as built: an undefined value one level down widens an OR; ORM-WHERE-OBJECT-UNDEFINED-Q1 (b) refuses `orWhere({ Qty: undefined })`
  it('a relation object whose only value is undefined matches every row with a related row', async () => {
    expect(skus(await UowOrderItem.where('Sku', 'NOPE').orWhere({ Order: { Total: undefined } }).order('Id'))).to.deep.equal(['A', 'B']);
    expect(totals(await UowOrder.where('Total', 0).orWhere({ Items: [{ Sku: undefined }, { Sku: 'Z' }] }).order('Id'))).to.deep.equal([10, 20]);
  });

  it('a plain object whose only key is undefined throws instead of adding no condition', () => {
    expect(() => UowOrderItem.where('Sku', 'NOPE').orWhere({ Qty: undefined })).to.throw(InvalidArgument, /every key is undefined \(Qty\)/);
  });
});
