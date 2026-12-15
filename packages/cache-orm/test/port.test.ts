import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import { QueryResultCache } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { bootCacheApp, seed, statements } from './support/app.js';
import type { StatementSpy } from './support/app.js';
import { Customer, Invoice } from './support/models.js';

/** Answers every select with no rows, so a select it served would send no SQL. */
class LateResultCache extends QueryResultCache {
  public lookup(): Promise<unknown[] | undefined> {
    return Promise.resolve([]);
  }
}

describe('a result cache the ORM does not consult', function () {
  this.timeout(30_000);

  let app: TestApp;
  let sql: StatementSpy;

  beforeEach(async () => {
    app = await bootCacheApp();
    await seed();
    sql = statements();
  });

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  const list = () => Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: '1m' });
  const portErrors = (count: sinon.SinonSpy): number => count.getCalls().filter((call) => call.calledWith('cache.error', 1, { layer: 'orm', op: 'port' })).length;

  it('counts every .cache() that a class registered after the boot leaves uncached', async () => {
    DI.register(LateResultCache).as(QueryResultCache);
    const count = sinon.spy(Perf, 'count');
    await list();
    await list();

    expect(sql.selects('customer_id')).to.have.length(2);
    expect(portErrors(count)).to.eq(2);
  });

  it('counts nothing while the ORM consults this package', async () => {
    const count = sinon.spy(Perf, 'count');
    await list();
    await list();

    expect(sql.selects('customer_id')).to.have.length(1);
    expect(portErrors(count)).to.eq(0);
  });

  it('counts every lookup by key of a model with a ttl that a class registered after the boot leaves uncached', async () => {
    DI.register(LateResultCache).as(QueryResultCache);
    const count = sinon.spy(Perf, 'count');
    await Customer.get(1);
    await Customer.get(1);

    expect(sql.selects('customer')).to.have.length(2);
    expect(portErrors(count)).to.eq(2);
  });
});
