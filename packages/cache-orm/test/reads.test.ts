import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { CacheKeys, CacheScope, CacheStore, MemoryCacheStore, NamedCache, anyTag, bulkTag, cache, partTag, rowTag } from '@spinajs/cache';
import type { CacheSettings } from '@spinajs/cache';
import { Injectable, NewInstance } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Perf } from '@spinajs/log-common';
import { ConnectionSessionSettings, QueryResultCache, RawQuery, SelectQueryBuilder } from '@spinajs/orm';
import type { SessionSettings } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { CacheOpaqueStatement, CacheUntrackedTable, statementKey } from '../src/index.js';
import { bootCacheApp, mainDriver, seed, statements } from './support/app.js';
import type { StatementSpy } from './support/app.js';
import { Customer, Invoice, Note } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class FailingScope extends CacheScope {
  public segments(): readonly string[] | null {
    throw new Error('scope down');
  }
}

/** A store that several processes share; the test bumps it as another process does. */
@NewInstance()
@Injectable(CacheStore)
class SharedStore extends MemoryCacheStore {
  public static opened: SharedStore;

  public override async configure(settings: CacheSettings): Promise<void> {
    await super.configure(settings);
    SharedStore.opened = this;
  }
}

let tenantSettings: SessionSettings | undefined;
// not TenantSettings: builder-methods.test.ts leaves a class of that name registered, and the container keys classes by name
class TenantSessionSettings extends ConnectionSessionSettings {
  public settings(): Promise<SessionSettings | undefined> {
    return Promise.resolve(tenantSettings);
  }
}

describe('.cache(): reads', function () {
  this.timeout(30_000);

  let app: TestApp;
  let sql: StatementSpy;

  const boot = async (options?: Parameters<typeof bootCacheApp>[0]): Promise<void> => {
    app = await bootCacheApp(options);
    await seed();
    sql = statements();
  };

  beforeEach(() => boot());

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  const ofCustomer = (customer: number) => Invoice.where('customer_id', customer).orderBy('Id').cache({ ttl: '1m' });

  it('serves the second run from the cache, with model instances of its own', async () => {
    const first: Invoice[] = await ofCustomer(1);
    const second: Invoice[] = await ofCustomer(1);

    expect(sql.selects()).to.have.length(1);
    expect(second.map((invoice) => [invoice.Id, invoice.Status])).to.deep.eq([
      [1, 'open'],
      [2, 'open'],
    ]);
    expect(second[0]).to.be.instanceOf(Invoice).and.not.eq(first[0]);
    expect(second[0].IsDirty).to.eq(false);
  });

  it('answers every hit with rows of its own: changing them does not change the entry', async () => {
    const raw = () => Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: '1m' }).asRaw<Array<Record<string, unknown>>>();
    await raw();
    const hit = await raw();
    hit[0].Status = 'changed';
    hit.pop();
    const again = await raw();

    expect(again.map((row) => row.Status)).to.deep.eq(['open', 'open']);
    expect(sql.selects()).to.have.length(1);
  });

  it('keys on the bindings: another customer is another entry', async () => {
    await ofCustomer(1);
    await ofCustomer(2);
    await ofCustomer(2);

    expect(sql.selects()).to.have.length(2);
  });

  it('caches nothing unless asked', async () => {
    await Invoice.where('customer_id', 1);
    await Invoice.where('customer_id', 1);
    await Note.query();
    await Note.query();

    expect(sql.selects()).to.have.length(4);
  });

  it('keeps .cache() on a clone, as its own member of Context', async () => {
    const query = ofCustomer(1);
    const copy = query.clone();
    await copy;
    await query.clone();

    expect(sql.selects()).to.have.length(1);
    expect(copy.Context.cache?.ttl).to.eq('1m');
    expect(copy.Context).to.not.eq(query.Context);
    expect(Invoice.query().Context.cache).to.eq(undefined);
  });

  it('caches a to-many populate that asks for itself: its select is a clone of the relation query', async () => {
    const withCached = () =>
      Customer.where('Name', 'ann').populate('Invoices', function () {
        this.cache({ ttl: '1m' });
      });
    await withCached();
    const [again]: Customer[] = await withCached();

    expect(again.Invoices.length).to.eq(2);
    expect(sql.selects('invoice')).to.have.length(1);
  });

  it('refuses .cache() in a belongsTo populate callback, whose query is merged into its parent', async () => {
    const merged = Invoice.where('Id', 1).populate('Customer', function () {
      this.cache({ ttl: '1m' });
    });

    await expect(merged).to.be.rejectedWith(InvalidOperation, /\.cache\(\) at [\s\S]*reads\.test\.ts[\s\S]*relation "Customer"[\s\S]*never runs on its own/);
    expect(sql.selects()).to.have.length(0);
  });

  it('refuses .cache() in a join callback, whose query is merged into the statement', () => {
    const joined = () =>
      Invoice.where('Id', 1).leftJoin<Customer>(
        Customer,
        function () {
          this.where('Name', 'ann');
        },
        function () {
          this.cache({ ttl: '1m' });
        },
      );

    expect(joined).to.throw(InvalidOperation, /\.cache\(\) at (?!at )[\s\S]*reads\.test\.ts[\s\S]*on a query that is merged/);
  });

  it('tags a partition read: another partition keeps it, its own partition and bulk drop it', async () => {
    await ofCustomer(1);
    await cache().invalidate([partTag('invoice', 'customer_id', '2')]);
    await ofCustomer(1);
    expect(sql.selects()).to.have.length(1);

    await cache().invalidate([partTag('invoice', 'customer_id', '1')]);
    await ofCustomer(1);
    await cache().invalidate([bulkTag('invoice')]);
    await ofCustomer(1);
    expect(sql.selects()).to.have.length(3);
  });

  it('tags a lookup by key with its row', async () => {
    const byKey = () => Invoice.where('Id', 1).cache({ ttl: '1m' });
    await byKey();
    await cache().invalidate([rowTag('invoice', '2'), anyTag('invoice')]);
    await byKey();
    expect(sql.selects()).to.have.length(1);

    await cache().invalidate([rowTag('invoice', '1')]);
    await byKey();
    expect(sql.selects()).to.have.length(2);
  });

  it('tags any other read of the table with the table', async () => {
    const open = () => Invoice.where('Status', 'open').cache({ ttl: '1m' });
    await open();
    await cache().invalidate([partTag('invoice', 'customer_id', '1'), rowTag('invoice', '1'), bulkTag('invoice')]);
    await open();
    expect(sql.selects()).to.have.length(1);

    await cache().invalidate([anyTag('invoice')]);
    await open();
    expect(sql.selects()).to.have.length(2);
  });

  it('adds the tags the author names', async () => {
    const totals = () => Invoice.where('customer_id', 1).cache({ ttl: '1m', tags: ['report:totals'] });
    await totals();
    await cache().invalidate(['report:totals']);
    await totals();

    expect(sql.selects()).to.have.length(2);
  });

  it("reads past the memory tier with consistency 'strict': it sees a write whose message has not arrived here", async () => {
    await app.dispose();
    await boot({ cache: { caches: { default: { store: 'TieredCacheStore', lower: SharedStore.name } } } });
    const list = (consistency: 'eventual' | 'strict') => Invoice.where('customer_id', 1).cache({ ttl: '1m', consistency });
    await list('eventual');
    await SharedStore.opened.bump([partTag('invoice', 'customer_id', '1')]);
    await list('eventual');
    expect(sql.selects()).to.have.length(1);

    await list('strict');
    await list('strict');
    expect(sql.selects()).to.have.length(2);
  });

  it('refuses a statement on a table no cacheable model declares, also when the table is only joined', async () => {
    await expect(Note.query().cache({ ttl: '1m' })).to.be.rejectedWith(CacheUntrackedTable, "'note' is not the table of a cacheable model");
    await expect(Invoice.query().leftJoin({ joinModel: Note, joinTableForeignKey: 'Id', sourceTablePrimaryKey: 'Id' }).cache({ ttl: '1m', tags: ['x'] })).to.be.rejectedWith(CacheUntrackedTable, "'note'");

    expect(sql.selects()).to.have.length(0);
  });

  it('refuses a statement it cannot describe, naming the call site, and caches it under the tags the author names', async () => {
    const raw = () => Invoice.where(RawQuery.create('Total >= ?', [0]));

    await expect(raw().cache({ ttl: '1m' })).to.be.rejectedWith(CacheOpaqueStatement, /^\.cache\(\) at [^\n]*reads\.test\.ts:\d+:\d+\)?: [\s\S]*cannot be described/);
    await raw().cache({ ttl: '1m', tags: ['invoice:raw'] });
    await raw().cache({ ttl: '1m', tags: ['invoice:raw'] });

    expect(sql.selects()).to.have.length(1);
  });

  it('refuses options it cannot honour at the call', () => {
    const extra: object = { size: 1 };

    expect(() => Invoice.query().cache({ ttl: 0 })).to.throw(InvalidArgument, '.cache(): ttl must be above 0, got 0');
    expect(() => Invoice.query().cache({ ttl: '1m', ...extra })).to.throw(InvalidArgument, ".cache(): unknown option 'size'");
    expect(() => Invoice.query().cache({ ttl: '1m', tags: [''] })).to.throw(InvalidArgument, '.cache(): tags must be a list of non-empty strings, got [""]');
    const swr: object = { swr: true };
    const consistency: object = { consistency: 'eventually' };
    const query = Invoice.query();

    expect(() => Invoice.query().cache({ ttl: '1m', ...swr })).to.throw(
      InvalidArgument,
      ".cache(): swr must be milliseconds or a duration such as '5m', got true",
    );
    expect(() => Invoice.query().cache({ ttl: '1m', cache: '' })).to.throw(InvalidArgument, '.cache(): cache must be a cache name, got ""');
    expect(() => Invoice.query().cache({ ttl: '1m', ...consistency })).to.throw(InvalidArgument, ".cache(): consistency must be 'eventual' or 'strict'");
    expect(() => {
      Reflect.apply(query.cache.bind(query), undefined, ['1m']);
    }).to.throw(InvalidArgument, '.cache(): options must be an object');
  });

  it('stores nothing a tag bump made old while the select ran: the next read goes to the database', async () => {
    sql.restore();
    const driver = mainDriver();
    const run = driver.executeOnDb.bind(driver);
    const sent: string[] = [];
    let bumped = false;
    sinon.stub(driver, 'executeOnDb').callsFake(async (...args: Parameters<typeof run>) => {
      sent.push(args[0]);
      const rows = await run(...args);
      if (!bumped) {
        bumped = true;
        // a write of another process commits and its bump arrives while these rows are on their way back
        await cache().invalidate([partTag('invoice', 'customer_id', '1')]);
      }
      return rows;
    });

    await ofCustomer(1);
    const second: Invoice[] = await ofCustomer(1);

    expect(second).to.have.length(2);
    expect(sent.filter((stmt) => /^\s*select/i.test(stmt))).to.have.length(2);
  });

  it('answers from the driver when the cache itself fails, and counts it', async () => {
    await app.dispose();
    await boot({ register: (container) => container.register(FailingScope).as(CacheScope) });
    const count = sinon.spy(Perf, 'count');

    const first: Invoice[] = await ofCustomer(1);
    const second: Invoice[] = await ofCustomer(1);

    expect([first.length, second.length]).to.deep.eq([2, 2]);
    expect(sql.selects()).to.have.length(2);
    expect(count.calledWith('cache.error', 1, sinon.match({ layer: 'orm', op: 'get' }))).to.eq(true);
  });

  it('answers its rows when the cache cannot take them, and counts it', async () => {
    sinon.stub(NamedCache.prototype, 'lookup').resolves({ hit: false, fill: () => Promise.reject(new Error('rows refused')) });
    const count = sinon.spy(Perf, 'count');
    const rows: Invoice[] = await ofCustomer(1);

    expect(rows.map((invoice) => invoice.Id)).to.deep.eq([1, 2]);
    expect(count.calledWith('cache.error', 1, { cache: 'default', layer: 'orm', op: 'set' })).to.eq(true);
  });

  it('keys on the connection', () => {
    const compiled = { expression: 'select 1', bindings: [1] };

    expect(statementKey(new CacheKeys(), 'other', compiled, undefined)).to.not.eq(statementKey(new CacheKeys(), 'main', compiled, undefined));
  });

  it('keys a cached select on its connection and on the session settings in scope', async () => {
    await app.dispose();
    await boot({ register: (container) => container.register(TenantSessionSettings).as(ConnectionSessionSettings) });
    const keys: string[] = [];
    sinon.stub(NamedCache.prototype, 'lookup').callsFake((...args: unknown[]) => {
      keys.push(String(args[0]));
      return Promise.resolve({ hit: false, fill: () => Promise.resolve() });
    });
    // the port is driven directly, so the sqlite driver never has to apply the session settings
    const port = await app.resolve(QueryResultCache);
    const ask = async () => {
      const query = ofCustomer(1);
      if (!(query instanceof SelectQueryBuilder)) throw new Error('ofCustomer() built no select builder');
      const compiled = query.toDB();
      await port.lookup(query, compiled);
      return compiled;
    };

    const compiled = await ask();
    tenantSettings = { 'app.tenant': 't1' };
    try {
      await ask();
    } finally {
      tenantSettings = undefined;
    }

    expect(keys[0]).to.eq(statementKey(new CacheKeys(), 'main', compiled, undefined));
    expect(keys[1]).to.eq(statementKey(new CacheKeys(), 'main', compiled, { 'app.tenant': 't1' }));
  });
});
