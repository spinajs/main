import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { CACHE_METRICS, stampBumps } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import { SchemaQueryBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { CacheTagLog, CacheTagLogWriteFailed } from '../src/index.js';
import { bootCacheApp, mainDriver, otherProcess } from './support/app.js';
import { logRows } from './support/log.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** Each test asks a process that has not looked the table up yet. */
describe('a look-up of cache_tag_log that fails', function () {
  this.timeout(30_000);

  const BUMPS = stampBumps(['any:customer']);

  let app: TestApp;

  const failNextLookup = (): void => {
    const look = sinon.stub(SchemaQueryBuilder.prototype, 'tableInfo').callThrough();
    look.onFirstCall().rejects(new Error('connection reset'));
  };

  beforeEach(async () => {
    app = await bootCacheApp();
  });

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  it('counts at a poll and is not remembered: the next transaction logs its invalidations', async () => {
    const bus = otherProcess();
    const before = (await logRows()).length;
    const count = sinon.spy(Perf, 'count');
    failNextLookup();
    await bus.poll();
    await mainDriver().transaction(() => bus.publishIn(mainDriver(), BUMPS));

    expect((await logRows()).slice(before).map((row) => row.tag)).to.deep.eq(['any:customer']);
    expect(count.calledWithMatch(CACHE_METRICS.error, 1, { op: 'poll' })).to.eq(true);
  });

  it('fails the transaction whose invalidations it leaves unlogged', async () => {
    const bus = otherProcess();
    failNextLookup();

    await expect(mainDriver().transaction(() => bus.publishIn(mainDriver(), BUMPS))).to.be.rejectedWith(CacheTagLogWriteFailed, 'cache_tag_log');
  });

  it('is counted outside a transaction, and this process still gets the tags', async () => {
    const bus = otherProcess();
    const got: string[] = [];
    const stop = bus.subscribe((bumps) => got.push(...bumps.map((bump) => bump.tag)));
    const count = sinon.spy(Perf, 'count');
    failNextLookup();
    try {
      await bus.publishIn(mainDriver(), BUMPS);

      expect(got).to.deep.eq(['any:customer']);
      expect(count.calledWithMatch(CACHE_METRICS.error, 1, { op: 'publish' })).to.eq(true);
    } finally {
      stop();
    }
  });

  it('fails the clean-up instead of answering 0', async () => {
    failNextLookup();

    await expect(DI.resolve(CacheTagLog).prune()).to.be.rejectedWith('connection reset');
  });
});
