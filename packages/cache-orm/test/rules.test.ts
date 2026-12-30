import 'mocha';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { CacheConfigError, CacheService, MemoryCacheStore, anyTag, bulkTag, cache, partTag } from '@spinajs/cache';
import { Perf } from '@spinajs/log-common';
import { Connection, DefaultReplicaRouter, HasMany, Model, ModelBase, Primary, QueryContext, RawQuery, Relation, ReplicaRouter, SelectQueryBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { CacheUntrackedTable, DbMessageTransport, OrmQueryResultCache, SelectCachePlanner } from '../src/index.js';
import { TRANSPORTS, bootCacheApp, mainDriver, otherTransport, seed, sqlite, statements } from './support/app.js';
import type { StatementSpy } from './support/app.js';
import { Customer, Invoice, Note } from './support/models.js';
import { until } from './support/timing.js';

chai.use(chaiAsPromised);

/** The customers again, with a relation to a model that is not cacheable. */
@Connection('main')
@Model('customer')
class NotedCustomer extends ModelBase<NotedCustomer> {
  @Primary()
  public Id!: number;

  @HasMany(Note, { foreignKey: 'Id', primaryKey: 'Id' })
  public Notes!: Relation<Note, NotedCustomer>;
}

describe('.cache(): transactions, replicas, populate, row lookups, staleness', function () {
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

  const list = () => Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: '1m' });

  it('never stores inside a transaction', async () => {
    await mainDriver().transaction(async () => {
      await list();
      await list();
    });
    await list();

    expect(sql.selects('customer_id')).to.have.length(3);
  });

  it('never reads the cache inside a transaction, also before its first write and for a table it never wrote', async () => {
    await list();
    const count = sinon.spy(Perf, 'count');
    await mainDriver().transaction(async () => {
      await list();
      await Note.insert({ Body: 'x' });
      await list();
    });

    expect(sql.selects('customer_id')).to.have.length(3);
    expect(count.calledWith('cache.skip', 1, { cache: 'default', layer: 'orm', reason: 'transaction' })).to.eq(true);
  });

  it('does not read the cache for a table the transaction wrote, and counts it', async () => {
    await list();
    const count = sinon.spy(Perf, 'count');
    await mainDriver().transaction(async () => {
      await Invoice.update({ Total: 0 }).where('Id', 3);
      const inside: Invoice[] = await list();
      expect(inside).to.have.length(2);
    });

    expect(sql.selects('customer_id')).to.have.length(2);
    expect(count.calledWith('cache.skip', 1, { cache: 'default', layer: 'orm', reason: 'transaction' })).to.eq(true);
  });

  it('never reads the cache inside a savepoint, nor after a savepoint that wrote and rolled back', async () => {
    await list();
    await mainDriver().transaction(async (driver) => {
      await driver.transaction(async () => {
        await list();
      });
      await driver
        .transaction(async () => {
          await Invoice.update({ Total: 0 }).where('Id', 3);
          throw new Error('undo');
        })
        .catch(() => undefined);
      await list();
    });

    expect(sql.selects('customer_id')).to.have.length(3);
  });

  it('keeps the reload of a save away from the cache, inside the save transaction', async () => {
    const ann: Customer = await Customer.get(1);
    await Customer.get(1);
    const lookup = sinon.spy(OrmQueryResultCache.prototype, 'lookup');
    ann.Name = 'ann, renamed';
    await ann.save({ reload: true });

    // two ORM guards keep it out (the transaction, and the onPrimary() of reloadSnapshots); with neither, lookup would run here
    expect(lookup.callCount).to.eq(0);
    // the first get(1) and the reload; the second get(1) is a hit
    expect(sql.selects()).to.have.length(2);
  });

  it('refuses .cache() inside a transaction as it does outside', async () => {
    const untracked = () => Note.where('Id', 1).cache({ ttl: '1m' });

    await expect(
      mainDriver().transaction(async () => {
        await untracked();
      }),
    ).to.be.rejectedWith(CacheUntrackedTable, "'note' is not the table of a cacheable model");
  });

  it('runs .cache() inside a transaction when the cache fails, and counts it', async () => {
    sinon.stub(SelectCachePlanner.prototype, 'plan').throws(new Error('cache down'));
    const count = sinon.spy(Perf, 'count');
    const inside: Invoice[] = await mainDriver().transaction(async () => await list());

    expect(inside).to.have.length(2);
    expect(count.calledWith('cache.error', 1, { layer: 'orm', op: 'get' })).to.eq(true);
  });

  it('refuses the name of a cache that is not configured outside a transaction only', async () => {
    const elsewhere = () => Invoice.where('customer_id', 1).cache({ ttl: '1m', cache: 'unconfigured' });
    const inside: Invoice[] = await mainDriver().transaction(async () => await elsewhere());

    expect(inside).to.have.length(2);
    await expect(elsewhere()).to.be.rejectedWith(CacheConfigError, /unconfigured/);
  });

  it('refuses and counts .cache() while the COMMIT of its transaction is in flight, as before it', async () => {
    const driver = mainDriver();
    const commit: unknown = Reflect.get(driver, '_commit');
    if (typeof commit !== 'function') throw new Error('the driver has no _commit() to hold');
    let sent = (): void => undefined;
    const committing = new Promise<void>((resolve) => (sent = resolve));
    const count = sinon.spy(Perf, 'count');
    let late: Promise<PromiseSettledResult<unknown>[]> = Promise.resolve([]);
    Reflect.set(driver, '_commit', async (context: unknown) => {
      sent();
      await new Promise((resolve) => setImmediate(resolve));
      await Reflect.apply(commit, driver, [context]);
    });
    await driver.transaction(async () => {
      late = Promise.allSettled([committing.then(() => list()), committing.then(() => Note.where('Id', 1).cache({ ttl: '1m' }))]);
    });
    const [listed, untracked] = await late;

    expect(count.calledWith('cache.skip', 1, { cache: 'default', layer: 'orm', reason: 'transaction' })).to.eq(true);
    expect(listed.status).to.eq('fulfilled');
    expect(untracked).to.have.property('reason').that.is.instanceOf(CacheUntrackedTable);
  });

  it('caches nothing for the populate of a select that asked for the primary', async () => {
    const fromPrimary = () => Customer.where('Id', 1).onPrimary().populate('Invoices').cache({ ttl: '1m' });
    await fromPrimary();
    await fromPrimary();

    expect(sql.selects('invoice')).to.have.length(2);
  });

  it('caches a populate under its own key with the .cache() of its parent', async () => {
    const withInvoices = () => Customer.where('Id', 1).populate('Invoices').cache({ ttl: '1m' });
    await withInvoices();
    const [again]: Customer[] = await withInvoices();

    expect(again.Invoices.length).to.eq(2);
    expect(sql.selects()).to.have.length(2);
  });

  it('leaves the populate of a hit to the router: a hit read no connection its relations could follow', async () => {
    await app.dispose();
    await boot({ cache: { orm: { replicaGuardMs: 0 } } });
    // resolved here, so a builder finds the router without replicas configured
    await app.resolve(ReplicaRouter);
    const pick = sinon.spy(DefaultReplicaRouter.prototype, 'pick');
    const askedForInvoices = (): number => pick.getCalls().filter((call) => call.args[1].Table === 'invoice').length;
    const withInvoices = () => Customer.where('Id', 1).populate('Invoices').cache({ ttl: '1m' });

    await withInvoices();
    expect(askedForInvoices()).to.eq(0);

    await cache().invalidate([bulkTag('invoice'), anyTag('invoice')]);
    await withInvoices();

    expect(askedForInvoices()).to.eq(1);
  });

  it('runs an inherited populate it cannot describe uncached, without throwing, and counts it', async () => {
    const count = sinon.spy(Perf, 'count');
    const withRaw = () =>
      Customer.where('Id', 1)
        .populate('Invoices', function () {
          this.where(RawQuery.create('Total >= ?', [0]));
        })
        .cache({ ttl: '1m' });
    await withRaw();
    await withRaw();

    expect(sql.selects('invoice')).to.have.length(2);
    expect(sql.selects()).to.have.length(3);
    expect(count.calledWith('cache.skip', 1, { cache: 'default', layer: 'orm', reason: 'opaque' })).to.eq(true);
  });

  it('runs an inherited populate of a model that is not cacheable uncached, without throwing, and counts it', async () => {
    await Note.insert({ Id: 1, Body: 'x' });
    const count = sinon.spy(Perf, 'count');
    const withNotes = () => NotedCustomer.where('Id', 1).populate('Notes').cache({ ttl: '1m' });
    await withNotes();
    await Note.update({ Body: 'y' }).where('Id', 1);
    const [customer]: NotedCustomer[] = await withNotes();

    expect(customer.Notes.map((note) => note.Body)).to.deep.eq(['y']);
    expect(sql.selects('customer')).to.have.length(1);
    expect(count.calledWith('cache.skip', 1, { cache: 'default', layer: 'orm', reason: 'untracked' })).to.eq(true);
  });

  it('caches a lookup by primary key of a model with a ttl, and nothing else on its own', async () => {
    await Customer.get(1);
    await Customer.get(1);
    await Customer.where('Name', 'ann');
    await Customer.where('Name', 'ann');
    await Invoice.where('Id', 1);
    await Invoice.where('Id', 1);

    expect(sql.selects()).to.have.length(5);
  });

  it('serves a stale list while one refresh replaces it', async () => {
    const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const stale = () => Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: 1000, swr: 60_000 });
    await stale();
    await mainDriver().executeOnDb("UPDATE invoice SET Status = 'paid' WHERE Id = 1", [], QueryContext.Update);
    clock.tick(2000);

    const served: Invoice[] = await stale();
    expect(served[0].Status).to.eq('open');
    await until(() => sql.selects('customer_id').length === 2);
    // the refresh stores its rows right after the driver answered
    await new Promise((resolve) => setTimeout(resolve, 100));
    const fresh: Invoice[] = await stale();

    expect(fresh[0].Status).to.eq('paid');
    expect(sql.selects('customer_id')).to.have.length(2);
  });

  it('refreshes the statement it served, not one the caller changed after the hit', async () => {
    const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const stale = () => Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: 1000, swr: 60_000 });
    await stale();
    clock.tick(2000);

    // The second versions read is the refresh's, after the hit was answered; it waits until the caller changed the builder.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const versions = sinon.stub(MemoryCacheStore.prototype, 'versions').callsFake(async function (this: MemoryCacheStore, tags: readonly string[]) {
      calls += 1;
      if (calls === 2) await held;
      return versions.wrappedMethod.call(this, tags);
    });

    const served = stale();
    await served;
    served.where('Status', 'paid');
    release();
    await until(() => sql.selects('customer_id').length === 2);
    // the refresh stores its rows right after the driver answered
    await new Promise((resolve) => setTimeout(resolve, 100));

    const [first, refreshed] = sql.selects('customer_id');
    expect(refreshed).to.eq(first);
    const again: Invoice[] = await stale();
    expect(again.map((invoice) => invoice.Id)).to.deep.eq([1, 2]);
  });
});

for (const transport of TRANSPORTS) {
  describe(`.cache(): the replica guard on ${transport}`, function () {
    this.timeout(30_000);

    let app: TestApp;

    const boot = async (orm: Record<string, unknown> = {}): Promise<void> => {
      app = await bootCacheApp({ transport, cache: { orm } });
      await seed();
    };

    afterEach(async () => {
      sinon.restore();
      await app.dispose();
    });

    const list = () => Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: '1m' });

    it('reads the primary on a miss right after a bump of one of its tags', async () => {
      await boot();
      await list();
      const primary = sinon.spy(SelectQueryBuilder.prototype, 'onPrimary');
      await cache().invalidate([partTag('invoice', 'customer_id', '1')]);
      await list();

      expect(primary.callCount).to.eq(1);
    });

    it('leaves a miss whose tags saw no bump to the router', async () => {
      await boot();
      // past the guard of the bumps the migrations and the seed made
      sinon.useFakeTimers({ now: Date.now() + 10_000, toFake: ['Date'] });
      await list();
      const primary = sinon.spy(SelectQueryBuilder.prototype, 'onPrimary');
      await cache().invalidate([partTag('invoice', 'customer_id', '1')]);
      await Invoice.where('customer_id', 2).orderBy('Id').cache({ ttl: '1m' });

      expect(primary.callCount).to.eq(0);
    });

    it('leaves the connection to the router when cache.orm.replicaGuardMs is 0', async () => {
      await boot({ replicaGuardMs: 0 });
      await list();
      const primary = sinon.spy(SelectQueryBuilder.prototype, 'onPrimary');
      await cache().invalidate([partTag('invoice', 'customer_id', '1')]);
      await list();

      expect(primary.callCount).to.eq(0);
    });
  });
}

describe('.cache(): the replica guard of a process that has not written yet', function () {
  this.timeout(30_000);

  let dir: string;
  let app: TestApp;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cache-orm-guard-'));
    const db = { DefaultConnection: 'main', Connections: [sqlite('main', join(dir, 'main.sqlite'))] };
    // The first app migrates the file; the second finds nothing to migrate, so it writes nothing while it boots.
    await (await bootCacheApp({ db })).dispose();
    app = await bootCacheApp({ db });
  });

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
    await rm(dir, { recursive: true, force: true });
  });

  it('records a message of another process that came before the first write or cached read', async () => {
    await app.resolve(CacheService);
    await (await otherTransport()).send({ origin: 'elsewhere', tags: [partTag('invoice', 'customer_id', '1')] });
    await (await app.resolve(DbMessageTransport)).poll();
    const primary = sinon.spy(SelectQueryBuilder.prototype, 'onPrimary');
    await Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: '1m' });

    expect(primary.callCount).to.eq(1);
  });
});
