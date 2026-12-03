import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { QueryMiddleware, SelectQueryBuilder, WriteObserver, queryOf } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, ICompilerOutput, QueryBuilder, WriteStatement } from '@spinajs/orm';
import { Lazy } from '@spinajs/util';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import sinon from 'sinon';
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

const attachedCalls: string[] = [];

class OnlyTotalTen extends QueryMiddleware {
  public afterQueryCreation(): void {}

  public beforeQueryExecution(query: QueryBuilder): void {
    attachedCalls.push(modelName(query));
    if (query instanceof SelectQueryBuilder) query.where('Total', 10);
  }
}

const lateCalls: string[] = [];

class LateFilter extends QueryMiddleware {
  public afterQueryCreation(): void {}

  public beforeQueryExecution(query: QueryBuilder): void {
    lateCalls.push(modelName(query));
    if (query instanceof SelectQueryBuilder) query.where('Sku', 'A');
  }
}

const captured: CapturedWrite[] = [];

class ItemWrites extends WriteObserver {
  interest({ model }: WriteStatement): CaptureInterest | undefined {
    return model === UowOrderItem ? { columns: ['Qty'], transactional: false } : undefined;
  }

  async observe(write: CapturedWrite): Promise<void> {
    captured.push(write);
  }
}

const skus = (items: UowOrderItem[]) => items.map((r) => r.Sku);

function asSelect(query: unknown): SelectQueryBuilder {
  if (!(query instanceof SelectQueryBuilder)) throw new Error('not a select builder');
  return query;
}

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const row of source) {
    out.push(row);
  }
  return out;
}

const count = (text: string, part: string): number => text.split(part).length - 1;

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
    DI.register(ItemWrites).as(WriteObserver);
  });

  after(() => {
    DI.unregister(BeforeRule);
    DI.unregister(ItemWrites);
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

  it('a clone taken before or after the source compiled runs the hooks of its own copy, once, and leaves the source alone', async () => {
    rule = (query) => {
      const sub = embedded(query);
      if (sub !== undefined && sub.Model === UowClient) sub.where('Name', 'acme');
    };
    const source = UowOrderItem.query()
      .order('Id')
      .populate('Order', function () {
        this.whereExist('Client', function () {
          this.whereNotNull('Id');
        });
      });

    const early = source.clone();
    sql(source);
    const late = source.clone();
    const again = source.clone();

    for (const query of [early, late, again]) {
      const capture = captureStatements();
      const items = await query;
      capture.restore();

      expect(skus(items)).to.deep.equal(['A']);
      expect(count(capture.statements[0].expression, '`uow_client_exists`.`Name` = ?')).to.eq(1);
    }
    expect(sql(source)).not.to.contain('`uow_client_exists`.`Name`');
  });

  it('toDB() to print runs no hook and changes nothing', () => {
    const seen = recordEmbedded();
    const query = UowClient.query().whereExist('Orders');

    const printed = sql(query);

    expect(seen).to.deep.equal([]);
    expect(sql(query)).to.eq(printed);
  });

  it('every page of a keyset stream runs the hooks of its own sub-query', async () => {
    pageByKeyset = true;
    let calls = 0;
    rule = (query) => {
      const sub = embedded(query);
      if (sub === undefined) return;
      calls += 1;
      if (sub.Model === UowOrder) sub.where('Total', 10);
    };

    const items = await collect(itemsOfSomeOrder().stream({ batchSize: 1 }));

    expect(skus(items)).to.deep.equal(['A']);
    expect(calls).to.eq(2);
  });

  it('only the before hooks run for a sub-query', async () => {
    afterCalls.length = 0;
    asked.length = 0;

    await itemsOfSomeOrder();

    expect(afterCalls).to.deep.equal(['UowOrderItem']);
    expect(asked).to.deep.equal(['UowOrderItem']);
  });

  it('a sub-query attached inside a Lazy callback is refused when the statement executes, not when it is printed', async () => {
    const late = () =>
      asSelect(
        UowOrderItem.query()
          .order('Id')
          .where(
            Lazy.oF(function (this: SelectQueryBuilder) {
              this.whereIn('order_id', UowOrder.query().select('Id'));
            }),
          ),
      );

    expect(sql(late())).to.contain('IN ( SELECT');
    await expect(late().execute()).to.be.rejectedWith(InvalidOperation, 'attached while the SQL was being built');
  });

  it('a query attached as a sub-query cannot run as a statement of its own', async () => {
    const sub = asSelect(UowOrder.query().select('Id'));
    const outer = UowOrderItem.query().whereIn('order_id', sub);

    expect(sql(outer)).to.contain('IN ( SELECT');
    await expect(sub.execute()).to.be.rejectedWith(InvalidOperation, 'attached to another query');
    await expect(sub.clone().execute()).to.be.rejectedWith(InvalidOperation, 'attached to another query');
    expect(await sub.clone().correlateWith(undefined)).to.have.length(2);
  });

  it('a refused selectCount() or paginate() of an attached query changes neither it nor the query it is attached to', async () => {
    const sub = asSelect(UowOrder.query().select('Id'));
    const outer = UowOrderItem.query().whereIn('order_id', sub);
    const printed = sql(outer);

    await expect(sub.selectCount()).to.be.rejectedWith(InvalidOperation, 'clone().correlateWith(undefined)');
    await expect(sub.paginate({ orderBy: [['Id', 'asc']], limit: 1 })).to.be.rejectedWith(InvalidOperation, 'clone().correlateWith(undefined)');

    expect(sql(outer)).to.eq(printed);
  });

  it('a hook that attaches a sub-query to every builder it is given is stopped', async () => {
    rule = (query) => {
      if (query instanceof SelectQueryBuilder && query.Model === UowOrder) query.whereIn('Id', UowOrder.query().select('Id'));
    };

    await expect(asSelect(UowOrder.query()).execute()).to.be.rejectedWith(InvalidOperation, 'nested deeper than 16 levels');
  });

  it('without a rule the SQL of a statement with a sub-query is what it was', async () => {
    const printed = sql(UowClient.query().whereExist('Orders'));

    const capture = captureStatements();
    await UowClient.query().whereExist('Orders');
    capture.restore();

    expect(capture.statements[0].expression).to.eq(printed);
    expect(printed).to.contain('EXISTS ( SELECT * FROM `uow_order` as `uow_order_exists` WHERE `uow_order_exists`.`client_id` = `uow_client`.`Id` )');
  });

  it('a correlation that a hook moved into a where group survives a clone of the query', () => {
    const query = asSelect(
      UowClient.query().whereExist('Orders', function () {
        this.whereNotNull('Id');
      }),
    );
    const sub = query.Statements.map((s) => s.SubQuery).find((s) => s !== undefined);
    if (sub === undefined) throw new Error('no sub-query');
    const callers = sub.Statements.splice(0);
    sub.where(function () {
      this.Statements.push(...callers);
    });

    expect(sql(query.clone())).to.contain('`uow_order_exists`.`client_id` = `uow_client`.`Id`');
  });

  it('a query that ran on its own runs its hooks again for a statement it is attached to afterwards', async () => {
    const orders = asSelect(UowOrder.query().select('Id'));
    await orders;
    rule = orderTotalIs(10);

    expect(skus(await UowOrderItem.query().order('Id').whereIn('order_id', orders))).to.deep.equal(['A']);
  });

  it('the write capture reads the keys of an update with a copy of its sub-query, whose hooks run too', async () => {
    captured.length = 0;
    rule = orderTotalIs(10);

    await UowOrderItem.update({ Qty: 5 }).whereIn('order_id', UowOrder.query().select('Id'));

    expect(captured.flatMap((write) => write.rows)).to.have.length(1);
    expect((await tableRows<{ Qty: number }>('uow_order_item')).map((r) => r.Qty)).to.deep.equal([5, 1]);
  });

  it('a sub-query in a hasMany populate callback runs its hooks when the relation loads', async () => {
    const seen = recordEmbedded();

    await UowClient.query().populate('Orders', function () {
      this.whereExist('Items');
    });

    expect(seen).to.deep.equal(['UowOrderItem']);
  });

  it('the bindings a hook adds sit inside the sub-query, between the bindings of the statement around it', async () => {
    rule = orderTotalIs(10);

    const capture = captureStatements();
    const items = await UowOrderItem.query()
      .order('Id')
      .where('Sku', '!=', 'C')
      .whereIn('order_id', UowOrder.query().select('Id').where('client_id', '<', 3))
      .where('Qty', '>', 0);
    capture.restore();

    expect(skus(items)).to.deep.equal(['A']);
    expect(capture.statements[0].bindings).to.deep.equal(['C', 3, 10, 0]);
  });

  it('a sub-query attached twice to one statement runs its hooks once', async () => {
    const seen = recordEmbedded();
    const orders = UowOrder.query().select('Id');

    await UowOrderItem.query().whereIn('order_id', orders).whereIn('order_id', orders);

    expect(seen).to.deep.equal(['UowOrder']);
  });

  it('a hook that groups first keeps its condition ANDed with a sub-query whose where ends in an OR', async () => {
    const ordersOfTwentyOrTen = () =>
      UowOrderItem.query()
        .order('Id')
        .whereExist('Order', function () {
          this.where('Total', 20).orWhere('Total', 10);
        });
    const ofClientOne =
      (grouped: boolean): Rule =>
      (query) => {
        const sub = embedded(query);
        if (sub === undefined || sub.Model !== UowOrder) return;
        (grouped ? sub.groupWhere() : sub).where('client_id', 1);
      };

    rule = ofClientOne(false);
    expect(skus(await ordersOfTwentyOrTen())).to.deep.equal(['A', 'B']);

    rule = ofClientOne(true);
    expect(skus(await ordersOfTwentyOrTen())).to.deep.equal(['A']);
  });

  it('a Lazy written inside a where group compiles against the query the group belongs to', async () => {
    const query = asSelect(
      UowOrderItem.query()
        .order('Id')
        .where(function () {
          this.where(
            Lazy.oF(function (this: SelectQueryBuilder) {
              this.where('Sku', 'A');
            }),
          );
        }),
    );

    expect(skus(await query)).to.deep.equal(['A']);
  });

  it('a middleware attached to a query runs for it when the query is a sub-query, and for no other builder', async () => {
    attachedCalls.length = 0;
    const orders = asSelect(UowOrder.query().select('Id')).attachMiddleware(new OnlyTotalTen());

    expect(skus(await UowOrderItem.query().order('Id').whereIn('order_id', orders))).to.deep.equal(['A']);
    expect(attachedCalls).to.deep.equal(['UowOrder']);
  });

  it('runs each hook once for the statement and once for its sub-query', async () => {
    const calls = new Map<QueryBuilder, number>();
    rule = (query) => {
      calls.set(query, (calls.get(query) ?? 0) + 1);
    };
    const orders = asSelect(UowOrder.query().select('Id'));
    const outer = asSelect(UowOrderItem.query().whereIn('order_id', orders));

    await outer;

    expect([...calls.keys()]).to.deep.equal([outer, orders]);
    expect([...calls.values()]).to.deep.equal([1, 1]);
  });

  it('a hook of a statement that embeds a sub-query cannot change the statement middlewares', async () => {
    lateCalls.length = 0;
    rule = (query) => {
      if (embedded(query) === undefined && query.Model === UowOrderItem) query.attachMiddleware(new LateFilter());
    };

    await expect(itemsOfSomeOrder().execute()).to.be.rejectedWith(InvalidOperation, 'while the query runs its beforeQueryExecution hooks');
    expect(lateCalls).to.deep.equal([]);
  });

  it('a hook of a sub-query cannot change the middlewares of the statement around it', async () => {
    lateCalls.length = 0;
    rule = (query) => {
      const source = embedded(query)?.CorrelationSource;
      if (source !== undefined) queryOf(source).attachMiddleware(new LateFilter());
    };

    const capture = captureStatements();
    await expect(UowOrderItem.query().order('Id').whereIn('order_id', UowOrder.query().select('Id')).execute()).to.be.rejectedWith(InvalidOperation, 'while the query runs its beforeQueryExecution hooks');
    capture.restore();

    expect(capture.statements).to.deep.equal([]);
    expect(lateCalls).to.deep.equal([]);
  });

  it('a second stream of the same builder runs the hooks of its sub-query again', async () => {
    const driver = UowOrderItem.query().Driver;
    // The in-memory database has no read handle: stream through execute() so that stream() takes the cursor path.
    sinon.stub(driver, 'canStreamNatively').resolves(true);
    sinon.stub(driver, 'executeStream').callsFake(async function* (builder: unknown) {
      yield* (await driver.execute(builder as QueryBuilder)) as unknown[];
    });
    let total = 10;
    rule = (query) => {
      const sub = embedded(query);
      if (sub !== undefined && sub.Model === UowOrder) sub.where('Total', total);
    };
    const query = UowOrderItem.query().order('Id').whereIn('order_id', UowOrder.query().select('Id'));

    try {
      expect(skus(await collect(query.stream()))).to.deep.equal(['A']);
      total = 20;
      const capture = captureStatements();
      const second = await collect(query.stream());
      capture.restore();

      expect(capture.statements[0].bindings).to.deep.equal([10, 20]);
      expect(skus(second)).to.deep.equal([]);
    } finally {
      sinon.restore();
    }
  });

  it('two streams of one builder at once both run the hooks of its sub-query', async () => {
    const driver = UowOrderItem.query().Driver;
    // The in-memory database has no read handle: stream through execute() so that stream() takes the cursor path.
    sinon.stub(driver, 'canStreamNatively').resolves(true);
    sinon.stub(driver, 'executeStream').callsFake(async function* (builder: unknown) {
      yield* (await driver.execute(builder as QueryBuilder)) as unknown[];
    });
    let statementHooks = 0;
    let subQueryHooks = 0;
    rule = async (query) => {
      const sub = embedded(query);
      if (sub === undefined) {
        statementHooks += 1;
        // The second stream walks its sub-query after the first one's hooks wrote into it.
        if (query.Model === UowOrderItem && statementHooks === 2) await new Promise((resolve) => setTimeout(resolve, 20));
        return;
      }
      if (sub.Model !== UowOrder) return;
      subQueryHooks += 1;
      sub.where('Total', 10);
    };
    const query = UowOrderItem.query().order('Id').whereIn('order_id', UowOrder.query().select('Id'));

    try {
      const results = await Promise.allSettled([collect(query.stream()), collect(query.stream())]);

      // Both executions write into the one sub-query builder: an execution either reads with the filter or is refused.
      expect(subQueryHooks).to.eq(2);
      for (const result of results) {
        if (result.status === 'fulfilled') expect(skus(result.value)).to.deep.equal(['A']);
        else expect(result.reason).to.be.instanceOf(InvalidOperation);
      }
    } finally {
      sinon.restore();
    }
  });
});
