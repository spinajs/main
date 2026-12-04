import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { QueryContext, QueryMiddleware, QueryResultCache, SelectQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder, ResultCacheMiss } from '@spinajs/orm';
import { bootUow, registerUowConnection, UowClient, UowOrder, UowOrderItem } from './uowFixture.js';

/** A model's static query is typed by its interface (`model.ts:522`); `clone()` and `stream()` are members of the class. */
function sel<Q extends object>(query: Q): Q & SelectQueryBuilder {
  if (!(query instanceof SelectQueryBuilder)) {
    throw new Error('not a select builder');
  }

  return query;
}

interface ISeenScope {
  table: string;
  scopes: readonly string[] | undefined;
}

const seen: ISeenScope[] = [];

class ScopeProbe extends QueryMiddleware {
  public afterQueryCreation(): void {}

  public beforeQueryExecution(): void {}

  // After the driver, like a result cache's view of the statement: the before hooks of its sub-queries have run.
  public afterQueryExecution(query: QueryBuilder): void {
    if (query.QueryContext === QueryContext.Select) {
      seen.push({ table: query.Table, scopes: query.Context.principalScopes });
    }
  }
}

describe('principal-scoped statements', function () {
  this.timeout(10000);

  before(() => {
    registerUowConnection();
    DI.register(ScopeProbe).as(QueryMiddleware);
  });

  after(() => {
    DI.unregister(ScopeProbe);
  });

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert([{ Name: 'ann' }, { Name: 'bob' }]);
    await UowOrder.insert({ Total: 10, client_id: 1 });
    seen.length = 0;
  });

  afterEach(() => DI.clearCache());

  it('is a member of the context of a select, an update and a delete builder', () => {
    const select = UowClient.query();
    const update = UowClient.update({ Name: 'x' });
    const remove = UowClient.destroy();

    expect([select.Context.principalScopes, update.Context.principalScopes, remove.Context.principalScopes]).to.deep.equal([undefined, undefined, undefined]);

    select.Context.principalScopes = ['authz'];
    update.Context.principalScopes = ['authz'];
    remove.Context.principalScopes = ['authz', 'rules'];

    expect(select.Context.principalScopes).to.deep.equal(['authz']);
    expect(update.Context.principalScopes).to.deep.equal(['authz']);
    expect(remove.Context.principalScopes).to.deep.equal(['authz', 'rules']);
  });

  it('follows a clone, and a mark added to the clone stays off the original', () => {
    const original = sel(UowClient.query());
    original.Context.principalScopes = ['authz'];

    const clone = original.clone();
    clone.Context.principalScopes = [...(clone.Context.principalScopes ?? []), 'rules'];

    expect(clone.Context.principalScopes).to.deep.equal(['authz', 'rules']);
    expect(original.Context.principalScopes).to.deep.equal(['authz']);
  });

  it('is on every page of a stream', async () => {
    const query = sel(UowClient.query());
    query.orderBy('Id');
    query.Context.principalScopes = ['authz'];

    const stream: AsyncIterable<UowClient> = query.stream({ batchSize: 1 });
    for await (const client of stream) {
      expect(client).to.be.instanceOf(UowClient);
    }

    expect(seen.length).to.be.greaterThan(1);
    expect(seen.every((s) => s.scopes?.length === 1 && s.scopes[0] === 'authz')).to.eq(true);
  });

  it('a populate select carries the marks of its relation query, not those of its parent', async () => {
    const parent = sel(UowClient.query()).populate('Orders');
    parent.Context.principalScopes = ['authz'];
    const clients: UowClient[] = await parent;

    expect(clients).to.have.length(2);
    expect(seen).to.deep.equal([
      { table: 'uow_client', scopes: ['authz'] },
      { table: 'uow_order', scopes: undefined },
    ]);

    seen.length = 0;
    const filtered: UowClient[] = await sel(UowClient.query()).populate('Orders', function () {
      this.Context.principalScopes = ['authz'];
    });

    expect(filtered).to.have.length(2);
    expect(seen).to.deep.equal([
      { table: 'uow_client', scopes: undefined },
      { table: 'uow_order', scopes: ['authz'] },
    ]);
  });

  it('a statement inherits the marks of a select it embeds, after its own', async () => {
    const inner = sel(UowClient.query());
    inner.select('Id');
    inner.Context.principalScopes = ['authz'];

    const outer = sel(UowOrder.query()).whereIn('client_id', inner);
    outer.Context.principalScopes = ['rules'];
    const orders: UowOrder[] = await outer;

    expect(orders).to.have.length(1);
    expect(outer.Context.principalScopes).to.deep.equal(['rules', 'authz']);
    expect(seen).to.deep.equal([{ table: 'uow_order', scopes: ['rules', 'authz'] }]);
  });
});

const offered: Array<readonly string[] | undefined> = [];

class ScopeRecordingCache extends QueryResultCache {
  public async lookup(query: SelectQueryBuilder): Promise<unknown[] | ResultCacheMiss | undefined> {
    offered.push(query.Context.principalScopes);
    return undefined;
  }
}

// The port is asked after the embedded selects' hooks ran: a cache refuses on the statement it is given.
describe('principal-scoped statements at the result cache port', function () {
  this.timeout(10000);

  before(() => {
    registerUowConnection();
    DI.register(ScopeRecordingCache).as(QueryResultCache);
  });

  after(() => {
    DI.unregister(ScopeRecordingCache);
  });

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'ann' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
    offered.length = 0;
  });

  afterEach(() => DI.clearCache());

  it('offers a statement with the marks it inherited from a select it embeds', async () => {
    const inner = sel(UowClient.query());
    inner.select('Id');
    inner.Context.principalScopes = ['authz'];

    const orders: UowOrder[] = await sel(UowOrder.query()).whereIn('client_id', inner);

    expect(orders).to.have.length(1);
    expect(offered).to.deep.equal([['authz']]);
  });

  it('offers a statement with the marks of a select embedded two levels down', async () => {
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
    const clients = sel(UowClient.query());
    clients.select('Id');
    clients.Context.principalScopes = ['authz'];
    const orders = sel(UowOrder.query());
    orders.select('Id');
    orders.whereIn('client_id', clients);

    const items: UowOrderItem[] = await sel(UowOrderItem.query()).whereIn('order_id', orders);

    expect(items).to.have.length(1);
    expect(offered).to.deep.equal([['authz']]);
  });
});
