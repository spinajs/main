import { DI } from '@spinajs/di';
import * as chai from 'chai';
import 'mocha';
import { QueryMiddleware } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { bootUow, registerUowConnection, UowClient, UowOrder } from './uowFixture.js';

declare module '@spinajs/orm' {
  interface BuilderContext {
    testLabel?: string;
  }
}

const expect = chai.expect;

const seen: string[] = [];

/** Records the label of every statement that runs, the way a package's middleware reads its own member. */
class Labels extends QueryMiddleware {
  public afterQueryCreation(): void {}

  public beforeQueryExecution(query: QueryBuilder): void {
    seen.push(`${query.Model?.name ?? 'none'}:${query.Context.testLabel ?? '-'}`);
  }
}

describe('builder context on statements that run (sqlite)', function () {
  this.timeout(10000);

  before(() => {
    registerUowConnection();
    DI.register(Labels).as(QueryMiddleware);
  });

  after(() => {
    DI.unregister(Labels);
  });

  beforeEach(async () => {
    await bootUow();
    seen.length = 0;
  });

  afterEach(() => DI.clearCache());

  it('a middleware reads the member of the statement it is given', async () => {
    const query = UowClient.query();
    query.Context.testLabel = 'a';

    await query;

    expect(seen).to.deep.equal(['UowClient:a']);
  });

  it('the clone that runs carries it', async () => {
    const query = UowClient.query();
    query.Context.testLabel = 'a';

    await query.clone();

    expect(seen).to.deep.equal(['UowClient:a']);
  });

  it('the loads of a to-many populate carry the members of the relation query', async () => {
    await UowClient.insert({ Name: 'c' });
    const [client] = await UowClient.query();
    await UowOrder.insert({ client_id: client.Id, Total: 10 });
    seen.length = 0;

    await UowClient.query().populate('Orders', function () {
      this.Context.testLabel = 'orders';
    });

    expect(seen).to.include('UowClient:-');
    expect(seen).to.include('UowOrder:orders');
  });

  it('a to-one populate hands nothing over to the statement it is merged into', async () => {
    await UowOrder.query().populate('Client', function () {
      this.Context.testLabel = 'client';
    });

    expect(seen).to.deep.equal(['UowOrder:-']);
  });

  it('a sub-query keeps its own context', () => {
    const orders = UowOrder.query().select('Id');
    orders.Context.testLabel = 'sub';
    const clients = UowClient.query().whereIn('Id', orders);

    expect(clients.Context.testLabel).to.equal(undefined);
    expect(orders.Context.testLabel).to.equal('sub');
  });
});
