import { DI } from '@spinajs/di';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { QueryMiddleware, SelectQueryBuilder, SelectQueryExtension } from '@spinajs/orm';
import type { BuilderExecution, QueryBuilder } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { db } from './common.js';
import './migrations/TestMigration_2022_02_08_01_13_00.js';
import { Category } from './models/Category.js';
import { bootUow, registerUowConnection, UowClient, UowOrder, UowOrderItem, UowOrderTag, UowTag } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

function label(execution: BuilderExecution): string {
  if (execution.kind === 'own') return 'own';
  if (execution.kind === 'recursive') return `recursive (${execution.relation.Name})`;
  if (execution.into === 'join') return 'merged into join';
  return `merged into ${execution.into} (${execution.relation.Name})`;
}

const modelOf = (query: QueryBuilder): string => query.Model?.name ?? 'no model';

const merges: string[] = [];
const events: string[] = [];
let refuse = false;

class MergeRecorder extends SelectQueryExtension {
  public readonly name = 'test.merge-recorder';
  public readonly methods = {};

  public onMerge(source: QueryBuilder, target: QueryBuilder): void {
    if (refuse) throw new InvalidOperation('merge refused');
    merges.push(`${modelOf(source)} -> ${modelOf(target)}: ${label(source.state().execution)}`);
    events.push(`onMerge ${modelOf(source)} -> ${modelOf(target)}`);
  }
}

class ExecutionRecorder extends QueryMiddleware {
  public afterQueryCreation(): void {}

  public beforeQueryExecution(query: QueryBuilder): void {
    if (query instanceof SelectQueryBuilder) events.push(`beforeQueryExecution ${modelOf(query)}: ${label(query.state().execution)}`);
  }
}

function expectInOrder(first: string, second: string): void {
  const a = events.indexOf(first);
  const b = events.indexOf(second);
  expect(a, `${first} in ${JSON.stringify(events)}`).to.be.at.least(0);
  expect(b, `${second} in ${JSON.stringify(events)}`).to.be.at.least(0);
  expect(a, `${first} before ${second}`).to.be.below(b);
}

describe('QueryExtension.onMerge', function () {
  this.timeout(30000);

  before(() => {
    registerUowConnection();
    DI.register(MergeRecorder).as(SelectQueryExtension);
    DI.register(ExecutionRecorder).as(QueryMiddleware);
  });

  after(() => {
    DI.unregister(MergeRecorder);
    DI.unregister(ExecutionRecorder);
  });

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
    await UowTag.insert({ Name: 'x' });
    await UowOrderTag.insert({ order_id: 1, tag_id: 1 });
    const driver = db().Connections.get('sqlite');
    if (!driver) throw new Error('no sqlite connection');
    await driver.insert().into('category').values([
      { Name: 'A', parent_id: null },
      { Name: 'A1', parent_id: 1 },
    ]);
    merges.length = 0;
    events.length = 0;
    refuse = false;
  });

  afterEach(() => DI.clearCache());

  it('a belongsTo populate is merged when the query runs, not when it is built', async () => {
    const query = UowOrderItem.where('Id', 1).populate('Order');
    expect(merges).to.deep.equal([]);

    await query;
    expect(merges).to.deep.equal(['UowOrder -> UowOrderItem: merged into parent (Order)']);
  });

  it('compiling the same query twice merges once', () => {
    const query = UowOrderItem.where('Id', 1).populate('Order');
    query.toDB();
    query.toDB();
    expect(merges).to.have.length(1);
  });

  it('a many-to-many populate is merged into its junction query', async () => {
    await UowOrder.where('Id', 1).populate('Tags');
    expect(merges).to.deep.equal(['UowTag -> UowTag: merged into junction (Tags)']);
  });

  it('a hasMany and a recursive populate merge nothing', async () => {
    await UowOrder.where('Id', 1).populate('Items');
    await Category.where('Id', 1).populate('Children');
    expect(merges).to.deep.equal([]);
  });

  it('a join callback is merged at the join() call', () => {
    void UowOrder.query().leftJoin<UowClient>(UowClient, function () {
      this.where('Name', 'acme');
    });
    expect(merges).to.deep.equal(['UowClient -> UowOrder: merged into join']);
  });

  it('count() merges a belongsTo populate at the call', () => {
    void UowOrderItem.query().populate('Order').count();
    expect(merges).to.deep.equal(['UowOrder -> UowOrderItem: merged into parent (Order)']);
  });

  it('a keyset stream merges once, before its first page runs', async () => {
    const skus: string[] = [];
    for await (const item of UowOrderItem.query().order('Id').populate('Order').stream({ batchSize: 1 })) skus.push(item.Sku);

    expect(skus).to.deep.equal(['A']);
    expect(merges).to.deep.equal(['UowOrder -> UowOrderItem: merged into parent (Order)']);
  });

  it('a hook that throws rejects the query', async () => {
    refuse = true;
    await expect(Promise.resolve(UowOrderItem.where('Id', 1).populate('Order'))).to.be.rejectedWith(InvalidOperation, 'merge refused');
  });

  it('a merge refused for a recursive builder reaches no hook', async () => {
    await expect(
      Promise.resolve(
        UowOrderItem.where('Id', 1).populate('Order', function () {
          this.withRecursive('Id', 'Id');
        }),
      ),
    ).to.be.rejectedWith(NotSupported);
    expect(merges).to.deep.equal([]);
  });

  it('reads the same rows with the hook installed', async () => {
    const [item] = await UowOrderItem.where('Id', 1).populate('Order');
    expect(item.Order.Value.Total).to.equal(10);
  });

  it('a populate is merged after beforeQueryExecution of the statement that runs', async () => {
    await UowOrderItem.where('Id', 1).populate('Order');
    expectInOrder('beforeQueryExecution UowOrderItem: own', 'onMerge UowOrder -> UowOrderItem');
  });

  it('a join callback is merged at the join call, before the statement runs', async () => {
    await UowOrder.query().leftJoin<UowClient>(
      UowClient,
      function () {
        this.where('Name', 'acme');
      },
      function () {
        this.where('Id', 1);
      },
    );
    expectInOrder('onMerge UowClient -> UowOrder', 'beforeQueryExecution UowOrder: own');
  });

  it('count() merges a belongsTo populate before beforeQueryExecution of the count statement', async () => {
    await UowOrderItem.query().populate('Order').count();
    expectInOrder('onMerge UowOrder -> UowOrderItem', 'beforeQueryExecution UowOrderItem: own');
  });

  it('the junction query of a many-to-many populate runs beforeQueryExecution after its merge', async () => {
    await UowOrder.where('Id', 1).populate('Tags');
    expectInOrder('onMerge UowTag -> UowTag', 'beforeQueryExecution UowTag: own');
  });
});
