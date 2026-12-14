import { DI } from '@spinajs/di';
import { SelectQueryBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, UowClient, UowOrder, UowOrderItem } from './uowFixture.js';

function selectOf(query: unknown): SelectQueryBuilder {
  if (!(query instanceof SelectQueryBuilder)) throw new Error('not a select builder');
  return query;
}

describe('setAlias() on a compiled query with a belongs-to populate', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowClient.insert({ Name: 'globex' });
    await UowOrder.insert({ Total: 10, client_id: 2 });
    await UowOrder.insert({ Total: 20, client_id: 1 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 2 });
  });

  afterEach(() => DI.clearCache());

  it('keeps the related columns on the relation alias after toDB() and clone().setAlias()', async () => {
    const query = UowOrder.query().populate('Client');
    query.toDB();

    const capture = captureStatements();
    const orders = await query.clone().setAlias('k');
    capture.restore();

    expect(orders.map((o) => [o.Id, o.client_id, o.Client.Value?.Id, o.Client.Value?.Name])).to.deep.equal([
      [1, 2, 2, 'globex'],
      [2, 1, 1, 'acme'],
    ]);
    expect(capture.statements[0].expression).to.match(/FROM `uow_order` as `k`/);
  });

  it('keeps the columns of a nested belongs-to populate on their aliases', async () => {
    const query = UowOrderItem.query().populate('Order', function () {
      this.where('Total', '>', 5);
      this.populate('Client');
    });
    query.toDB();

    const items = await query.clone().setAlias('k');

    expect(items.map((i) => [i.Sku, i.Order.Value?.Total, i.Order.Value?.Client.Value?.Name])).to.deep.equal([['A', 20, 'acme']]);
  });

  it('moves a merged column without an alias to the new alias', () => {
    const query = UowOrder.query().setAlias('o');
    query.mergeBuilder(UowOrder.query().select('Total'));
    query.setAlias('k');

    const out = query.toDB();
    expect((Array.isArray(out) ? out[0] : out).expression).to.contain('SELECT `k`.`Total` FROM `uow_order` as `k`');
  });

  it('moves a merged column that followed an earlier alias, also on a clone() of a compiled populate', async () => {
    const query = UowOrder.query();
    query.mergeBuilder(UowOrder.query().select('Id').select('client_id'));
    query.populate('Client');
    query.toDB();

    const orders = await query.clone().setAlias('k');

    expect(orders.map((o) => [o.Id, o.client_id, o.Client.Value?.Name])).to.deep.equal([
      [1, 2, 'globex'],
      [2, 1, 'acme'],
    ]);
  });

  it('moves a merged column on the previous alias on each setAlias()', () => {
    const query = UowOrder.query().setAlias('o');
    query.mergeBuilder(UowOrder.query().setAlias('o').select('Total'));
    query.setAlias('k').setAlias('m');

    const out = query.toDB();
    expect((Array.isArray(out) ? out[0] : out).expression).to.contain('SELECT `m`.`Total` FROM `uow_order` as `m`');
  });

  it('reports a merged column as merged by the query that took it over and its clone, not by the query it came from', () => {
    const source = selectOf(UowOrder.query().select('Total'));
    const query = selectOf(UowOrder.query());
    query.mergeBuilder(source);
    const [total] = source.getColumns();
    const copy = query.clone();

    expect(query.isMerged(total)).to.equal(true);
    expect(source.isMerged(total)).to.equal(false);
    expect(copy.getColumns().map((c) => copy.isMerged(c))).to.deep.equal([true]);
    expect(query.isMerged(copy.getColumns()[0])).to.equal(false);
  });

  it('reports a column merged twice as merged by the last query only', () => {
    const first = selectOf(UowOrder.query().select('Total'));
    const middle = selectOf(UowOrder.query());
    const last = selectOf(UowOrder.query());
    middle.mergeBuilder(first);
    last.mergeBuilder(middle);
    const [total] = first.getColumns();

    expect(last.isMerged(total)).to.equal(true);
    expect(middle.isMerged(total)).to.equal(false);
  });
});
