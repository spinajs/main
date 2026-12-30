import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { CACHE_METRICS } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import { SchemaQueryBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { CacheTagLog, CacheTagLogWriteFailed } from '../src/index.js';
import { bootCacheApp, mainDriver, otherTransport } from './support/app.js';
import { logRows } from './support/log.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** Each test asks a process that has not looked the table up yet. */
describe('a look-up of cache_tag_log that fails', function () {
  this.timeout(30_000);

  const MESSAGE = { origin: 'other', tags: ['any:customer'] };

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
    const transport = await otherTransport();
    const before = (await logRows()).length;
    const count = sinon.spy(Perf, 'count');
    failNextLookup();
    await transport.poll();
    await mainDriver().transaction(() => transport.on(mainDriver()).send(MESSAGE));

    expect((await logRows()).slice(before).map((row) => row.tag)).to.deep.eq(['any:customer']);
    expect(count.calledWithMatch(CACHE_METRICS.error, 1, { op: 'poll' })).to.eq(true);
  });

  it('fails the transaction whose invalidations it leaves unlogged', async () => {
    const transport = await otherTransport();
    failNextLookup();

    await expect(mainDriver().transaction(() => transport.on(mainDriver()).send(MESSAGE))).to.be.rejectedWith(CacheTagLogWriteFailed, 'cache_tag_log');
  });

  it('refuses the message with the plain error outside a transaction', async () => {
    const transport = await otherTransport();
    failNextLookup();

    await expect(transport.on(mainDriver()).send(MESSAGE)).to.be.rejectedWith('connection reset').and.eventually.not.be.instanceOf(CacheTagLogWriteFailed);
  });

  it('fails the clean-up instead of answering 0', async () => {
    failNextLookup();

    await expect(DI.resolve(CacheTagLog).prune()).to.be.rejectedWith('connection reset');
  });
});
