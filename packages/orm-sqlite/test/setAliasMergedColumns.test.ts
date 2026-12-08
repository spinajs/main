import { DI } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, UowClient, UowOrder, UowOrderItem } from './uowFixture.js';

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
});
