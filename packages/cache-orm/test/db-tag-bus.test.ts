import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { CACHE_METRICS, CacheService, InProcessTagBus, cache, stampBumps } from '@spinajs/cache';
import { Perf } from '@spinajs/log-common';
import type { TestApp } from '@spinajs/testing';
import { CacheTagLogWriteFailed, CacheUnlistedModel, CacheableModels, DbTagBus } from '../src/index.js';
import { CACHE_TAG_LOG_TABLE } from '../src/tag-log.js';
import { bootCacheApp, mainDriver, otherProcess, seed, statements } from './support/app.js';
import { logRows } from './support/log.js';
import { Customer, Invoice, Note } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe("DbTagBus: the log in the writer's transaction", function () {
  this.timeout(30_000);

  let app: TestApp;
  let seen: string[][];
  let stop: () => void;

  const busOf = async (): Promise<DbTagBus> => {
    const bus = (await app.resolve(CacheService)).bus;
    if (!(bus instanceof DbTagBus)) throw new Error('the bus is not DbTagBus');
    return bus;
  };

  beforeEach(async () => {
    app = await bootCacheApp();
    await seed();
    seen = [];
    stop = (await busOf()).subscribe((bumps) => seen.push(bumps.map((bump) => bump.tag)));
  });

  afterEach(async () => {
    stop();
    sinon.restore();
    await app.dispose();
  });

  it('is the bus whenever the package is installed, and cache.bus still names another', async () => {
    expect((await app.resolve(CacheService)).bus).to.be.instanceOf(DbTagBus);
    stop();
    stop = () => undefined;
    await app.dispose();
    app = await bootCacheApp({ cache: { bus: 'InProcessTagBus' } });

    expect((await app.resolve(CacheService)).bus).to.be.instanceOf(InProcessTagBus);
  });

  it('appends inside the transaction: a rollback leaves no row and delivers nothing', async () => {
    const before = (await logRows()).length;
    await expect(
      mainDriver().transaction(async () => {
        await Customer.update({ Name: 'x' }).where('Id', 1);
        expect(await logRows()).to.have.length(before + 2);
        throw new Error('roll back');
      }),
    ).to.be.rejectedWith('roll back');

    expect(await logRows()).to.have.length(before);
    expect(seen).to.deep.eq([]);
  });

  it('delivers a committed write here when transaction() resolves, from rows of its own origin', async () => {
    const sql = statements();
    const list = () => Invoice.where('customer_id', 1).cache({ ttl: '1m' });
    await list();
    const before = (await logRows()).length;
    await mainDriver().transaction(async () => {
      await Invoice.update({ Status: 'void' }).where('Id', 1);
    });
    const origin = (await busOf()).origin;

    expect(seen).to.deep.eq([['any:invoice', 'bulk:invoice']]);
    expect((await logRows()).slice(before).map((row) => [row.tag, row.origin])).to.deep.eq([
      ['any:invoice', origin],
      ['bulk:invoice', origin],
    ]);
    await list();
    expect(sql.selects('customer_id')).to.have.length(2);
  });

  it('appends and delivers at once outside a transaction', async () => {
    const before = (await logRows()).length;
    await Customer.update({ Name: 'x' }).where('Id', 1);

    expect(seen).to.deep.eq([['row:customer:1', 'any:customer']]);
    expect(await logRows()).to.have.length(before + 2);
  });

  it('appends nothing for a model that is not cacheable', async () => {
    const before = (await logRows()).length;
    await Note.insert({ Body: 'x' });

    expect(await logRows()).to.have.length(before);
  });

  it('logs an invalidation outside a write on cache.orm.tagLog.connection', async () => {
    const before = (await logRows()).length;
    await cache().invalidate(['report:totals']);

    expect((await logRows()).slice(before).map((row) => row.tag)).to.deep.eq(['report:totals']);
    expect(seen).to.deep.eq([['report:totals']]);
  });

  it('delivers an autocommitted write here when its append fails, and the write stands', async () => {
    await mainDriver().schema().dropTable(CACHE_TAG_LOG_TABLE);
    const count = sinon.spy(Perf, 'count');
    await Customer.update({ Name: 'x' }).where('Id', 1);
    const ann: Customer = await Customer.get(1);

    expect(ann.Name).to.eq('x');
    expect(seen).to.deep.eq([['row:customer:1', 'any:customer']]);
    expect(count.calledWithMatch(CACHE_METRICS.error, 1, { op: 'publish' })).to.eq(true);
  });

  it('fails a transaction whose invalidations it cannot append, naming the tag log', async () => {
    await mainDriver().schema().dropTable(CACHE_TAG_LOG_TABLE);
    await expect(
      mainDriver().transaction(async () => {
        await Customer.update({ Name: 'x' }).where('Id', 1);
      }),
    ).to.be.rejectedWith(CacheTagLogWriteFailed, 'cache_tag_log');
    const ann: Customer = await Customer.get(1);

    expect(ann.Name).to.eq('ann');
    expect(seen).to.deep.eq([]);
  });

  it('degrades to this process when the log table is missing from the start, and the transaction commits', async () => {
    await mainDriver().schema().dropTable(CACHE_TAG_LOG_TABLE);
    const fresh = otherProcess();
    const got: string[] = [];
    const stopFresh = fresh.subscribe((bumps) => got.push(...bumps.map((bump) => bump.tag)));
    try {
      await mainDriver().transaction(() => fresh.publishIn(mainDriver(), stampBumps(['any:customer'])));

      expect(got).to.deep.eq(['any:customer']);
    } finally {
      stopFresh();
    }
  });

  it('reports an unlisted cacheable class at a poll instead of rejecting', async () => {
    const bus = await busOf();
    const count = sinon.spy(Perf, 'count');
    const all = sinon
      .stub(CacheableModels.prototype, 'all')
      .throws(new CacheUnlistedModel('UnlistedCustomer is declared cacheable, but the Orm does not list it'));
    try {
      expect(await bus.poll()).to.eq(0);
      expect(count.calledWithMatch(CACHE_METRICS.error, 1, { op: 'poll' })).to.eq(true);
    } finally {
      all.restore();
    }
  });

  it('stops its tail when the application is disposed, also after a cached read', async () => {
    await Invoice.where('customer_id', 1).cache({ ttl: '1m' });
    const bus = await busOf();
    stop();
    stop = () => undefined;
    expect(bus.Polling).to.eq(true);
    await app.dispose();

    expect(bus.Polling).to.eq(false);
    app = await bootCacheApp();
  });
});
