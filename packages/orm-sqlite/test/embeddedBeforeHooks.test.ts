import { DI } from '@spinajs/di';
import { QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, rows as tableRows, UowClient, UowOrder, UowOrderItem, UowOrderTag, UowTag } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Rule = (query: QueryBuilder) => void | Promise<void>;

let rule: Rule | undefined;
let pageByKeyset = false;
const afterCalls: string[] = [];
const asked: string[] = [];

const modelName = (query: QueryBuilder): string => query.Model?.name ?? 'no model';

class BeforeRule extends QueryMiddleware {
  public afterQueryCreation(): void {}

  public beforeQueryExecution(query: QueryBuilder): void | Promise<void> {
    return rule?.(query);
  }

  public afterQueryExecution(query: QueryBuilder): void {
    afterCalls.push(modelName(query));
  }

  // A middleware that asks for a transaction makes stream() page by keyset.
  public transactional(query: QueryBuilder): boolean {
    asked.push(modelName(query));
    return pageByKeyset;
  }
}

const skus = (items: UowOrderItem[]) => items.map((r) => r.Sku);

function asSelect(query: unknown): SelectQueryBuilder {
  if (!(query instanceof SelectQueryBuilder)) throw new Error('not a select builder');
  return query;
}

/** The builder, when the hook runs for a select that is part of another statement. */
function embedded(query: QueryBuilder): SelectQueryBuilder | undefined {
  return query instanceof SelectQueryBuilder && query.CorrelationSource !== undefined ? query : undefined;
}

/** Records the model of every embedded select the before hook runs for. */
function recordEmbedded(): string[] {
  const seen: string[] = [];
  rule = (query) => {
    if (embedded(query) !== undefined) seen.push(modelName(query));
  };
  return seen;
}

function orderTotalIs(total: number): Rule {
  return (query) => {
    const sub = embedded(query);
    if (sub !== undefined && sub.Model === UowOrder) sub.where('Total', total);
  };
}

const itemsOfSomeOrder = () =>
  UowOrderItem.query()
    .order('Id')
    .whereExist('Order', function () {
      this.whereNotNull('Id');
    });

describe('query middlewares and sub-queries', function () {
  this.timeout(30000);

  before(() => {
    registerUowConnection();
    DI.register(BeforeRule).as(QueryMiddleware);
  });

  after(() => {
    DI.unregister(BeforeRule);
  });

  beforeEach(async () => {
    rule = undefined;
    pageByKeyset = false;
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowClient.insert({ Name: 'vip' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
    await UowOrder.insert({ Total: 20, client_id: 2 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
    await UowOrderItem.insert({ Sku: 'B', Qty: 1, order_id: 2 });
    await UowTag.insert({ Name: 'x' });
    await UowOrderTag.insert({ order_id: 1, tag_id: 1 });
  });

  afterEach(() => DI.clearCache());

  it('runs the before hooks of the sub-query of each relation type, after those of the statement', async () => {
    const seen: string[] = [];
    rule = (query) => {
      seen.push(`${modelName(query)}${embedded(query) !== undefined ? ' (embedded)' : ''}`);
    };

    await itemsOfSomeOrder();
    await UowClient.query().whereExist('Orders');
    await UowOrder.query().whereExist('Tags');

    expect(seen).to.deep.equal(['UowOrderItem', 'UowOrder (embedded)', 'UowClient', 'UowOrder (embedded)', 'UowOrder', 'UowOrderTag (embedded)']);
  });

  it('a condition the hook adds filters inside the sub-query', async () => {
    rule = orderTotalIs(10);

    const capture = captureStatements();
    const items = await itemsOfSomeOrder();
    capture.restore();

    expect(skus(items)).to.deep.equal(['A']);
    expect(capture.statements[0].expression).to.contain('`uow_order_exists`.`Total` = ?');
  });

  it('an asynchronous hook is awaited before the SQL is built', async () => {
    rule = async (query) => {
      await new Promise((resolve) => setImmediate(resolve));
      const sub = embedded(query);
      if (sub !== undefined && sub.Model === UowOrder) sub.where('Total', 20);
    };

    expect(skus(await itemsOfSomeOrder())).to.deep.equal(['B']);
  });

  it('a query passed to whereIn, whereNotIn, whereExist and whereNotExists runs its hooks', async () => {
    const seen = recordEmbedded();
    const orderIds = () => UowOrder.query().select('Id');

    await UowOrderItem.query().whereIn('order_id', orderIds());
    await UowOrderItem.query().whereNotIn('order_id', orderIds());
    await UowOrderItem.query().whereExist(orderIds());
    await UowOrderItem.query().whereNotExists(orderIds());

    expect(seen).to.deep.equal(['UowOrder', 'UowOrder', 'UowOrder', 'UowOrder']);
  });

  it('a sub-query nested in a sub-query runs its hooks after the one around it', async () => {
    const seen = recordEmbedded();

    await UowClient.query().whereExist('Orders', function () {
      this.whereExist('Items');
    });

    expect(seen).to.deep.equal(['UowOrder', 'UowOrderItem']);
  });

  it('sub-queries in a group, a join callback, a to-one populate callback and a condition column run their hooks', async () => {
    const seen = recordEmbedded();

    await UowOrderItem.query().where(function () {
      this.whereExist('Order', function () {
        this.whereNotNull('Id');
      });
    });
    await UowOrder.query().leftJoin('Client', function () {
      this.whereExist('Orders');
    });
    await UowOrderItem.query().populate('Order', function () {
      this.whereExist('Client', function () {
        this.whereNotNull('Id');
      });
    });
    await asSelect(UowOrder.query().select('*')).selectCondition('HasItems', function () {
      this.whereExist('Items');
    });

    expect(seen).to.deep.equal(['UowOrder', 'UowOrder', 'UowClient', 'UowOrderItem']);
  });

  it('update and delete statements run the hooks of their sub-queries', async () => {
    rule = orderTotalIs(10);

    await UowOrderItem.update({ Qty: 5 }).whereIn('order_id', UowOrder.query().select('Id'));
    expect((await tableRows<{ Qty: number }>('uow_order_item')).map((r) => r.Qty)).to.deep.equal([5, 1]);

    await UowOrderItem.destroy().whereIn('order_id', UowOrder.query().select('Id'));
    expect((await tableRows<{ Sku: string }>('uow_order_item')).map((r) => r.Sku)).to.deep.equal(['B']);
  });

  it('a throw in the hook of a sub-query rejects the statement before it is sent', async () => {
    rule = (query) => {
      if (embedded(query) !== undefined) throw new Error('sub-query refused');
    };

    const capture = captureStatements();
    await expect(UowClient.query().whereExist('Orders').execute()).to.be.rejectedWith('sub-query refused');
    capture.restore();

    expect(capture.statements).to.deep.equal([]);
  });

  it('a sub-query that a hook attaches to the statement runs its own hooks', async () => {
    rule = (query) => {
      const sub = embedded(query);
      if (sub !== undefined && sub.Model === UowOrder) sub.where('Total', 10);
      if (sub === undefined && query instanceof SelectQueryBuilder && query.Model === UowOrderItem) query.whereIn('order_id', UowOrder.query().select('Id'));
    };

    expect(skus(await UowOrderItem.query().order('Id'))).to.deep.equal(['A']);
  });
});
