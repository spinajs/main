import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { CACHE_METRICS } from '@spinajs/cache';
import { Perf } from '@spinajs/log-common';
import { MessageBus } from '@spinajs/message-bus';
import type { TestApp } from '@spinajs/testing';
import { CacheTagLogWriteFailed, CacheUnlistedModel, CacheableModels, DbMessageTransport } from '../src/index.js';
import { CACHE_TAG_LOG_TABLE } from '../src/tag-log.js';
import { bootCacheApp, driverNamed, heard, mainDriver, seed, statements } from './support/app.js';
import { logRows } from './support/log.js';
import { Customer, Invoice, Note, Report } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe("the log in the writer's transaction", function () {
  this.timeout(30_000);

  let app: TestApp;
  let seen: string[][];

  beforeEach(async () => {
    app = await bootCacheApp();
    await seed();
    seen = await heard(app);
  });

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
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

  it('appends in the log of the connection that wrote, so a rollback there takes the tags back', async () => {
    const reports = driverNamed('reports');
    const [main, before] = [(await logRows()).length, (await logRows(reports)).length];
    await reports.transaction(() => Report.insert({ Id: 1, Title: 'x' }));
    const committed = (await logRows(reports)).slice(before);

    expect(committed.map((row) => row.tag)).to.include('any:report');
    await expect(
      reports.transaction(async () => {
        await Report.insert({ Id: 2, Title: 'y' });
        throw new Error('roll back');
      }),
    ).to.be.rejectedWith('roll back');
    expect(await logRows(reports)).to.have.length(before + committed.length);
    expect(await logRows()).to.have.length(main);
  });

  it('delivers a committed write here when transaction() resolves, and not again from its own rows', async () => {
    const sql = statements();
    const list = () => Invoice.where('customer_id', 1).cache({ ttl: '1m' });
    await list();
    const before = (await logRows()).length;
    await mainDriver().transaction(async () => {
      await Invoice.update({ Status: 'void' }).where('Id', 1);
    });
    const rows = (await logRows()).slice(before);

    expect(seen).to.deep.eq([['any:invoice', 'bulk:invoice']]);
    expect(rows.map((row) => row.tag)).to.deep.eq(['any:invoice', 'bulk:invoice']);
    await (await app.resolve(DbMessageTransport)).poll();
    expect(seen).to.have.length(1);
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

  it('delivers an autocommitted write here when its append fails, and the write stands', async () => {
    await mainDriver().schema().dropTable(CACHE_TAG_LOG_TABLE);
    const count = sinon.spy(Perf, 'count');
    await Customer.update({ Name: 'x' }).where('Id', 1);
    const ann: Customer = await Customer.get(1);

    expect(ann.Name).to.eq('x');
    expect(seen).to.deep.eq([['row:customer:1', 'any:customer']]);
    expect(count.calledWith('messageBus.publishFailed', 1)).to.eq(true);
  });

  it('counts an invalidation whose transport cannot start, and the write stands', async () => {
    sinon.stub(await app.resolve(MessageBus), 'transport').rejects(new Error('no transport'));
    const count = sinon.spy(Perf, 'count');
    await Customer.update({ Name: 'x' }).where('Id', 1);
    const ann: Customer = await Customer.where('Name', 'x').firstOrFail();

    expect(ann.Id).to.eq(1);
    expect(seen).to.deep.eq([]);
    expect(count.calledWith(CACHE_METRICS.error, 1, { layer: 'orm', op: 'publish' })).to.eq(true);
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

  it('reports an unlisted cacheable class at a poll instead of rejecting', async () => {
    const transport = await app.resolve(DbMessageTransport);
    const count = sinon.spy(Perf, 'count');
    const all = sinon
      .stub(CacheableModels.prototype, 'all')
      .throws(new CacheUnlistedModel('UnlistedCustomer is declared cacheable, but the Orm does not list it'));
    try {
      expect(await transport.poll()).to.eq(0);
      expect(count.calledWithMatch(CACHE_METRICS.error, 1, { op: 'poll' })).to.eq(true);
    } finally {
      all.restore();
    }
  });
});
