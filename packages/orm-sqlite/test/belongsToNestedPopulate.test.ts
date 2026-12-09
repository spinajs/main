import { DI } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, UowClient, UowOrder, UowOrderItem, UowOrderTag, UowTag } from './uowFixture.js';

describe('relations populated under a belongsTo populate', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
    await UowOrderItem.insert({ Sku: 'B', Qty: 1, order_id: 1 });
    await UowTag.insert({ Name: 'x' });
    await UowOrderTag.insert({ order_id: 1, tag_id: 1 });
  });

  afterEach(() => DI.clearCache());

  it('loads a to-many, a many-to-many and a to-one under it, each to-many with one select', async () => {
    const capture = captureStatements();
    const [item] = await UowOrderItem.where('Sku', 'A').populate('Order', function () {
      this.populate('Items');
      this.populate('Tags');
      this.populate('Client');
    });
    capture.restore();

    const order = item.Order.Value;
    expect(order.Client.Value?.Name).to.equal('acme');
    expect(order.Items.map((i) => i.Sku).sort()).to.deep.equal(['A', 'B']);
    expect(order.Tags.map((t) => t.Name)).to.deep.equal(['x']);
    expect(capture.statements.filter((s) => s.context === QueryContext.Select)).to.have.length(3);
  });

  it('reads a column of a join nested under the belongsTo populate in the select list', async () => {
    await UowClient.insert({ Name: 'globex' });
    await UowOrder.insert({ Total: 20, client_id: 2 });
    await UowOrderItem.insert({ Sku: 'C', Qty: 1, order_id: 2 });

    const capture = captureStatements();
    const items = await UowOrderItem.where('Sku', '!=', 'B').populate('Order', function () {
      this.leftJoin<UowClient>(
        UowClient,
        function () {
          this.where('Name', '!=', '');
        },
        function () {
          this.select('Name', 'ClientName');
        },
      );
    });
    capture.restore();

    const byItem = items.map((i) => [i.Sku, i.Order.Value.Total, (i as UowOrderItem & { ClientName?: string }).ClientName]);
    expect(byItem.sort()).to.deep.equal([
      ['A', 10, 'acme'],
      ['C', 20, 'globex'],
    ]);
    const [select] = capture.statements.filter((s) => s.context === QueryContext.Select);
    expect(select.expression).to.contain(' LEFT JOIN `uow_client` as `$Order_UowClient$` ON `$Order$`.`client_id` = `$Order_UowClient$`.`Id`');
  });

  it('keeps the alias of a join that is not nested', () => {
    const query = UowOrder.query().leftJoin<UowClient>(
      UowClient,
      function () {
        this.where('Name', '!=', '');
      },
      function () {
        this.select('Name', 'ClientName');
      },
    );

    expect((query.toDB() as { expression: string }).expression).to.contain(' LEFT JOIN `uow_client` as `$UowClient$` ON ');
  });

  it('loads nothing more when the belongsTo populate has no nested relation', async () => {
    const capture = captureStatements();
    const [item] = await UowOrderItem.where('Sku', 'A').populate('Order');
    capture.restore();

    expect(item.Order.Value.Total).to.equal(10);
    expect(capture.statements.filter((s) => s.context === QueryContext.Select)).to.have.length(1);
  });
});
