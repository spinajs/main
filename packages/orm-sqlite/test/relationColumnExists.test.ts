import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { ICompilerOutput, IWhereBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, rows, UowClient, UowNode, UowOrder, UowOrderItem, UowOrderTag, UowTag } from './uowFixture.js';

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

const skus = (items: UowOrderItem[]) => items.map((r) => r.Sku);
const totals = (orders: UowOrder[]) => orders.map((o) => o.Total);

describe('relation columns as EXISTS', function () {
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
    await UowTag.insert({ Name: 'urgent' });
    await UowOrderTag.insert({ order_id: 1, tag_id: 1 });
  });

  afterEach(() => DI.clearCache());

  it('orWhere on a belongsTo column is a correlated EXISTS and populates nothing', async () => {
    const query = () => UowOrderItem.where('Sku', 'B').orWhere('Order.Total', 10).order('Id');

    expect(sql(query())).to.contain('WHERE `Sku` = ? OR ( `order_id` IS NOT NULL AND EXISTS ( SELECT * FROM `uow_order` as `uow_order_exists` WHERE `uow_order_exists`.`Total` = ? AND `uow_order_exists`.`Id` = `uow_order_item`.`order_id` ) )');
    expect(sql(query())).to.not.contain('JOIN');
    expect(skus(await query())).to.deep.equal(['A', 'B']);
  });

  it('orWhere on a hasMany column matches parents through any child', async () => {
    expect(totals(await UowOrder.where('Total', 999).orWhere('Items.Sku', 'B').order('Id'))).to.deep.equal([20]);
  });

  it('orWhere on a many-to-many column matches parents through the junction', async () => {
    expect(totals(await UowOrder.where('Total', 999).orWhere('Tags.Name', 'urgent').order('Id'))).to.deep.equal([10]);
  });

  it('a longer path nests one EXISTS per hop', async () => {
    expect(skus(await UowOrderItem.where('Sku', 'NOPE').orWhere('Order.Client.Name', 'acme').order('Id'))).to.deep.equal(['A']);
  });

  it('a relation column inside a group is an EXISTS', async () => {
    const items = await UowOrderItem.query()
      .where(function () {
        this.where('Order.Total', 20);
      })
      .order('Id');

    expect(skus(items)).to.deep.equal(['B']);
  });

  it('a relation column on an update is an EXISTS', async () => {
    await UowOrderItem.update({ Qty: 5 }).where('Order.Total', 20);

    const all = await rows<{ Sku: string; Qty: number }>('uow_order_item');
    expect(all.map((r) => `${r.Sku}${r.Qty}`).sort()).to.deep.equal(['A1', 'B5']);
  });

  it('in a belongsTo populate callback the EXISTS stays in the relation group', async () => {
    const items = await UowOrderItem.where('Qty', 1)
      .order('Id')
      .populate('Order', function () {
        this.where('Total', 999).orWhere('Client.Name', 'acme');
      });

    expect(skus(items)).to.deep.equal(['A']);
  });

  it('in a hasMany populate callback the EXISTS stays inside the key filter group', async () => {
    const capture = captureStatements();
    try {
      await UowOrder.query()
        .order('Id')
        .populate('Items', function () {
          this.where('Sku', 'NOPE').orWhere('Order.Total', 10);
        });
    } finally {
      capture.restore();
    }

    expect(capture.statements[1].expression).to.contain('WHERE ( `$Items$`.`Sku` = ? OR ( `$Items$`.`order_id` IS NOT NULL AND EXISTS ( SELECT * FROM `uow_order` as `uow_order_exists` WHERE `uow_order_exists`.`Total` = ? AND `uow_order_exists`.`Id` = `$Items$`.`order_id` ) ) ) AND `$Items$`.`order_id` IN (');
  });

  it('a to-many relation column inside a whereExist() callback filters the sub-query, not dropped by a populate', async () => {
    const items = await UowOrderItem.query()
      .whereExist('Order', function () {
        this.where('Items.Sku', 'B');
      })
      .order('Id');

    expect(skus(items)).to.deep.equal(['B']);
  });

  it('a relation column inside a sub-query of its own table correlates with that sub-query', async () => {
    await UowNode.insert({ Name: 'root' });
    await UowNode.insert({ Name: 'child', parent_id: 1 });
    await UowNode.insert({ Name: 'leaf', parent_id: 2 });
    const names = (nodes: UowNode[]) => nodes.map((n) => n.Name).sort();
    const grandparentRoot = function (this: IWhereBuilder<unknown>) {
      this.whereExist('Parent', function () { this.where('Parent.Name', 'root'); });
    };

    expect(names(await UowNode.query().where(grandparentRoot))).to.deep.equal(['leaf']);
    expect(names(await UowNode.query().whereNot(grandparentRoot))).to.deep.equal(['child', 'root']);
    expect(names(await UowNode.query().whereExist('Children', function () { this.where('Name', 'x').orWhere('Parent.Name', 'child'); }))).to.deep.equal(['child']);
  });

  it('an operator reaches the sub-query', async () => {
    const query = () => UowOrderItem.where('Sku', 'NOPE').orWhere('Order.Total', '>', 10);
    expect(sql(query())).to.contain('`uow_order_exists`.`Total` > ?');
    expect(skus(await query())).to.deep.equal(['B']);
  });

  it('a path through the same table twice throws', () => {
    expect(() => UowNode.query().orWhere('Parent.Parent.Name', 'root')).to.throw(InvalidArgument, 'relation column Parent.Parent.Name passes table uow_node twice');
  });

  it('a path past a many-to-many relation throws', () => {
    expect(() => UowOrder.query().orWhere('Tags.Name.X', 1)).to.throw(InvalidArgument, 'relation column Tags.Name.X cannot continue past the many-to-many relation Tags');
  });

  it('a top-level relation column on a select still populates', async () => {
    const items = await UowOrderItem.where('Order.Total', 20);

    expect(skus(items)).to.deep.equal(['B']);
    expect(items[0].Order.Value!.Total).to.eq(20);
  });
});
