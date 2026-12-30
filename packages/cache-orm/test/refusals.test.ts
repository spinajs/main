import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { CacheConfigError } from '@spinajs/cache';
import { Perf } from '@spinajs/log-common';
import { RawQuery } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { CacheOpaqueStatement } from '../src/index.js';
import { bootCacheApp, seed, statements } from './support/app.js';
import type { StatementSpy } from './support/app.js';
import { Customer, Invoice } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

for (const onOpaque of ['throw', 'skip']) {
  describe(`.cache(): refusals with cache.orm.onOpaque '${onOpaque}'`, function () {
    this.timeout(30_000);

    let app: TestApp;
    let sql: StatementSpy;

    beforeEach(async () => {
      app = await bootCacheApp({ cache: { orm: { onOpaque } } });
      await seed();
      sql = statements();
    });

    afterEach(async () => {
      sinon.restore();
      await app.dispose();
    });

    it('refuses a statement scoped to the principal, naming its sources, also when it names its tags', async () => {
      const scoped = Invoice.where('customer_id', 1);
      scoped.Context.principalScopes = ['authz', 'row-fields'];

      await expect(scoped.cache({ ttl: '1m', tags: ['invoice:list'] })).to.be.rejectedWith(CacheOpaqueStatement, /refusals\.test\.ts[\s\S]*filtered for the current user by authz, row-fields\. Such a statement cannot be cached, also not with tags/);
      expect(sql.selects()).to.have.length(0);
    });

    it('does not cache a lookup by key that a source scoped to the principal', async () => {
      const scopedGet = () => {
        const query = Customer.where('Id', 1);
        query.Context.principalScopes = ['authz'];
        return query;
      };
      await Customer.where('Id', 1); // unscoped: stored under the same key
      await scopedGet();
      await scopedGet();

      expect(sql.selects()).to.have.length(3);
    });

    it('caches the same statement when no source scoped it', async () => {
      const plain = () => Invoice.where('customer_id', 1).cache({ ttl: '1m' });
      await plain();
      await plain();

      expect(sql.selects()).to.have.length(1);
    });
  });
}

describe(".cache(): cache.orm.onOpaque 'skip'", function () {
  this.timeout(30_000);

  let app: TestApp;
  let sql: StatementSpy;

  beforeEach(async () => {
    app = await bootCacheApp({ cache: { orm: { onOpaque: 'skip' } } });
    await seed();
    sql = statements();
  });

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  it('throws a configuration error of the cache instead of running uncached', async () => {
    await expect(Invoice.where('customer_id', 1).cache({ ttl: '1m', cache: 'unconfigured' })).to.be.rejectedWith(CacheConfigError, /unconfigured/);
    expect(sql.selects()).to.have.length(0);
  });

  it('runs a statement it cannot describe uncached and counts it', async () => {
    const count = sinon.spy(Perf, 'count');
    const raw = () => Invoice.where(RawQuery.create('Total >= ?', [0])).cache({ ttl: '1m' });
    await raw();
    await raw();

    expect(sql.selects()).to.have.length(2);
    expect(count.calledWith('cache.skip', 1, { cache: 'default', layer: 'orm', reason: 'opaque' })).to.eq(true);
  });

  it('runs an inherited populate that a source scoped to the principal uncached, without throwing, and counts it', async () => {
    const count = sinon.spy(Perf, 'count');
    const withInvoices = (scoped: boolean) =>
      Customer.where('Id', 1)
        .populate('Invoices', function () {
          if (scoped) this.Context.principalScopes = ['authz'];
        })
        .cache({ ttl: '1m' });
    // unscoped: its populate select is stored under the key the scoped ones compile to
    await withInvoices(false);
    await withInvoices(true);
    await withInvoices(true);

    expect(sql.selects('invoice')).to.have.length(3);
    expect(count.calledWith('cache.skip', 1, { cache: 'default', layer: 'orm', reason: 'principal' })).to.eq(true);
  });
});
