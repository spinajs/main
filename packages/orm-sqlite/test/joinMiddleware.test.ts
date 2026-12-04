import { DI } from '@spinajs/di';
import { createQuery, JoinMethod, QueryContext, QueryMiddleware, RawQuery, SelectQueryBuilder } from '@spinajs/orm';
import type { ICompilerOutput, IQueryJoin } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import sinon from 'sinon';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, UowClient, UowOrder, UowOrderItem, UowOrderTag, UowTag } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

let rule: ((join: IQueryJoin) => void) | undefined;

class JoinRule extends QueryMiddleware {
  public afterQueryCreation(): void {}

  public beforeQueryExecution(): void {}

  public onJoin(join: IQueryJoin): void {
    rule?.(join);
  }
}

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

const skus = (rows: UowOrderItem[]) => rows.map((r) => r.Sku);
const itemsWithOrder = () => UowOrderItem.where('Qty', 1).order('Id').populate('Order');
const orderTotals = (rows: UowOrderItem[]) => rows.map((r) => r.Order.Value?.Total);

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const row of source) {
    out.push(row);
  }
  return out;
}

function sqliteDriver(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is no SqliteOrmDriver');
  }
  return driver;
}

function orderTotalIs(total: () => number): (join: IQueryJoin) => void {
  return (join) => {
    if (join.table === 'uow_order') {
      join.on(function () {
        this.where('Total', total());
      });
    }
  };
}

describe('query middleware conditions on joins', function () {
  this.timeout(30000);

  before(() => {
    registerUowConnection();
    DI.register(JoinRule).as(QueryMiddleware);
  });

  after(() => {
    DI.unregister(JoinRule);
  });

  beforeEach(async () => {
    rule = undefined;
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowClient.insert({ Name: 'vip' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
    await UowOrder.insert({ Total: 20, client_id: 2 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
    await UowOrderItem.insert({ Sku: 'B', Qty: 1, order_id: 2 });
  });

  afterEach(() => DI.clearCache());

  it('a condition on a to-one populate goes into the ON: the row stays, the relation is empty', async () => {
    rule = (join) => {
      if (join.table === 'uow_order') {
        join.on(function () {
          this.where('Total', 10);
        });
      }
    };

    const capture = captureStatements();
    const rows = await itemsWithOrder();
    capture.restore();

    expect(skus(rows)).to.deep.equal(['A', 'B']);
    expect(rows[0].Order.Value.Total).to.eq(10);
    expect(rows[1].Order.Value).to.eq(undefined);
    expect(capture.statements[0].expression).to.contain('ON `$UowOrderItem$`.`order_id` = `$Order$`.`Id` AND ( `$Order$`.`Total` = ? )');
    expect(capture.statements[0].bindings).to.deep.equal([10, 1]);
  });

  it('describes a to-one populate at every depth, and the select being built', () => {
    const seen: IQueryJoin[] = [];
    rule = (join) => {
      seen.push(join);
    };

    const query = UowOrderItem.where('Qty', 1).populate('Order', function () {
      this.populate('Client');
    });
    sql(query);

    expect(seen.map((j) => [j.table, j.alias, j.model, j.method, j.relation?.Name])).to.deep.equal([
      ['uow_order', '$Order$', undefined, JoinMethod.LEFT, 'Order'],
      ['uow_client', '$Order$.$Client$', undefined, JoinMethod.LEFT, 'Client'],
    ]);
    seen.forEach((j) => expect(j.query).to.equal(query));
  });

  it('a condition on a nested to-one populate empties that relation only', async () => {
    rule = (join) => {
      if (join.table === 'uow_client') {
        join.on(function () {
          this.where('Name', 'acme');
        });
      }
    };

    const query = UowOrderItem.where('Qty', 1)
      .order('Id')
      .populate('Order', function () {
        this.populate('Client');
      });
    expect(sql(query)).to.contain('AND ( `$Order$.$Client$`.`Name` = ? )');

    const rows = await query;
    expect(rows[0].Order.Value?.Client.Value?.Name).to.eq('acme');
    expect(rows[1].Order.Value.Total).to.eq(20);
    expect(rows[1].Order.Value.Client.Value).to.eq(undefined);
  });

  it('a join the caller wrote is asked, with its model and relation', async () => {
    const seen: IQueryJoin[] = [];
    rule = (join) => {
      seen.push(join);
      if (join.model === UowClient) {
        join.on(function () {
          this.where('Name', 'vip');
        });
      }
    };

    const capture = captureStatements();
    const rows = await UowOrder.select().order('Id').innerJoin('Client');
    capture.restore();

    expect(rows.map((r) => r.Id)).to.deep.equal([2]);
    expect(capture.statements[0].expression).to.contain('ON `$uow_order$`.`client_id` = `$UowClient$`.`Id` AND ( `$UowClient$`.`Name` = ? )');
    expect([seen[0].table, seen[0].alias, seen[0].method, seen[0].relation?.Name]).to.deep.equal(['uow_client', '$UowClient$', JoinMethod.INNER, 'Client']);
  });

  it('a join inside a populate callback is asked under its nested alias', () => {
    const seen: string[] = [];
    rule = (join) => {
      seen.push(join.alias);
    };

    sql(
      UowOrderItem.where('Qty', 1).populate('Order', function () {
        this.leftJoin('Client');
      }),
    );

    expect([...seen].sort()).to.deep.equal(['$Order$', '$Order.UowClient$']);
  });

  it('every run reads the middleware again: a clone taken before or after compile, in another context', async () => {
    let total = 10;
    rule = orderTotalIs(() => total);

    const query = itemsWithOrder();
    const early = query.clone();
    sql(query);
    const late = query.clone();

    expect(orderTotals(await early)).to.deep.equal([10, undefined]);
    total = 20;
    expect(orderTotals(await late)).to.deep.equal([undefined, 20]);
    expect(orderTotals(await query)).to.deep.equal([undefined, 20]);
  });

  it('every page of a stream carries the condition', async () => {
    rule = orderTotalIs(() => 10);

    const capture = captureStatements();
    const rows = await collect(itemsWithOrder().stream({ batchSize: 1 }));
    capture.restore();

    expect(skus(rows)).to.deep.equal(['A', 'B']);
    expect(orderTotals(rows)).to.deep.equal([10, undefined]);
    const selects = capture.statements.filter((s) => s.context === QueryContext.Select);
    expect(selects.every((s) => s.expression.includes('AND ( `$Order$`.`Total` = ? )'))).to.eq(true);
  });

  it('an orWhere in a condition stays inside its brackets', async () => {
    rule = (join) => {
      if (join.model === UowClient) {
        join.on(function () {
          this.where('Name', 'none').orWhere('Name', 'vip');
        });
      }
    };

    const capture = captureStatements();
    const rows = await UowOrder.select().order('Id').innerJoin('Client');
    capture.restore();

    expect(rows.map((r) => r.Id)).to.deep.equal([2]);
    expect(capture.statements[0].expression).to.contain('`$UowClient$`.`Id` AND ( `$UowClient$`.`Name` = ? OR `$UowClient$`.`Name` = ? )');
  });

  it('two conditions are two groups, and both hold', async () => {
    rule = (join) => {
      if (join.model !== UowClient) return;
      join.on(function () {
        this.where('Id', 2);
      });
      join.on(function () {
        this.where('Name', 'none').orWhere('Name', 'acme');
      });
    };

    // Client 2 is 'vip'. Ungrouped, `Id = 2 AND Name = 'none' OR Name = 'acme'` would join client 1 to order 1.
    const rows = await UowOrder.select().order('Id').innerJoin('Client');

    expect(rows.map((r) => r.Id)).to.deep.equal([]);
  });

  it('a condition with a between is qualified with the join alias', () => {
    rule = (join) => {
      if (join.table === 'uow_order') {
        join.on(function () {
          this.whereBetween('Total', [5, 15]);
        });
      }
    };

    expect(sql(itemsWithOrder())).to.contain('`$Order$`.`Total` BETWEEN ? AND ?');
  });

  it('a condition on a to-one populate is read with the target model: a relation name stands for its foreign key', () => {
    rule = (join) => {
      if (join.table === 'uow_order') {
        join.on(function () {
          this.where('Client', 2);
        });
      }
    };

    expect(sql(itemsWithOrder())).to.contain('AND ( `$Order$`.`client_id` = ? )');
  });

  it('a throw in onJoin rejects the query', async () => {
    rule = () => {
      throw new Error('join refused');
    };

    await expect(itemsWithOrder().execute()).to.be.rejectedWith('join refused');
  });

  it('a raw join is not asked', () => {
    const seen: string[] = [];
    rule = (join) => {
      seen.push(join.table);
    };

    sql(UowOrder.select().innerJoin(RawQuery.create('`uow_client` AS c ON c.`Id` = `client_id`')));

    expect(seen).to.deep.equal([]);
  });

  it('without a condition the join is the SQL it was', () => {
    expect(sql(itemsWithOrder())).to.contain('ON `$UowOrderItem$`.`order_id` = `$Order$`.`Id` WHERE ');
  });

  it('tells a middleware whether the build belongs to an execution', async () => {
    const seen: boolean[] = [];
    rule = (join) => {
      seen.push(join.executing);
    };

    const query = itemsWithOrder();
    sql(query);
    expect(seen).to.deep.equal([false]);

    seen.length = 0;
    await query.clone();
    expect(seen).to.deep.equal([true]);

    // The source of a keyset stream is built once to compile its relations; only the pages run.
    seen.length = 0;
    await collect(itemsWithOrder().stream({ batchSize: 1 }));
    expect(seen[0]).to.eq(false);
    expect(seen.length).to.be.greaterThan(1);
    expect(seen.slice(1).every((executing) => executing)).to.eq(true);

    seen.length = 0;
    await UowOrder.select().whereExist(UowOrderItem.select().innerJoin('Order'));
    expect(seen).to.deep.equal([true]);
  });

  it('a many-to-many target is asked on the junction select, with its relation', async () => {
    const seen: IQueryJoin[] = [];
    rule = (join) => {
      seen.push(join);
    };
    await UowTag.insert({ Name: 'red' });
    await UowOrderTag.insert({ order_id: 1, tag_id: 1 });

    await UowOrder.where('Id', 1).populate('Tags');

    expect(seen.map((j) => [j.table, j.alias, j.model, j.method, j.relation?.Name, j.executing])).to.deep.equal([['uow_tag', '$Tags$', undefined, JoinMethod.LEFT, 'Tags', true]]);
    expect(seen[0].query.Table).to.eq('uow_order_tag');
  });

  it('the target of whereExist on a many-to-many relation is asked with its relation', () => {
    const seen: IQueryJoin[] = [];
    rule = (join) => {
      seen.push(join);
    };

    sql(
      UowOrder.select().whereExist('Tags', function () {
        this.where('Name', 'red');
      }),
    );

    expect(seen.map((j) => [j.table, j.model, j.method, j.relation?.Name])).to.deep.equal([['uow_tag', UowTag, JoinMethod.RIGHT, 'Tags']]);
  });

  it('a statement compiled for a cursor stream is an execution', async () => {
    const seen: boolean[] = [];
    rule = (join) => {
      seen.push(join.executing);
    };
    const driver = sqliteDriver();
    const native = sinon.stub(driver, 'canStreamNatively').resolves(true);
    const cursor = sinon.stub(driver, 'executeStreamOnDb').returns((async function* () {})());

    try {
      await collect(itemsWithOrder().stream({ batchSize: 1 }));
    } finally {
      native.restore();
      cursor.restore();
    }

    // the cursor path compiles once, inside executeStream(); there is no source build
    expect(seen).to.deep.equal([true]);
  });

  // JH-Q1 default A; under answer B this test expects [true] and is renamed accordingly.
  it('a select compiled into a view body is no execution', async () => {
    const seen: boolean[] = [];
    rule = (join) => {
      seen.push(join.executing);
    };

    await sqliteDriver()
      .schema()
      .createView('jm_item_orders', (v) => {
        v.as(createQuery(UowOrderItem, SelectQueryBuilder).query.leftJoin('Order'));
      });

    expect(seen).to.deep.equal([false]);
  });
});
