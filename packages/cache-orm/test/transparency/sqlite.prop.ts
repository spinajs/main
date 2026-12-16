import 'mocha';
import '@spinajs/orm-sqlite';
import { expect } from 'chai';
import sinon from 'sinon';
import { CacheService } from '@spinajs/cache';
import { cacheTransparency } from '@spinajs/testing-orm/cache-transparency';
import { cacheOrmSubject, TRANSPARENCY_CACHE, TRANSPARENCY_CACHE_CAPTURE, violationMessage } from './subject.js';

describe('cache transparency on sqlite', function () {
  this.timeout(0);

  afterEach(() => sinon.restore());

  for (const store of ['memory', 'tiered'] as const) {
    it(`sqlite ${store}: a cached read answers what an uncached read answers`, async () => {
      const report = await cacheTransparency({ subject: cacheOrmSubject(), dialect: 'sqlite', store, cache: TRANSPARENCY_CACHE });

      expect(report.reads).to.be.at.least(report.runs);
      expect(report.hits).to.be.above(0);
      expect(report.refusals).to.be.above(0);
    });
  }

  it('sqlite memory capture: bulk writes bump only the rows the write capture read', async () => {
    const report = await cacheTransparency({ subject: cacheOrmSubject(), dialect: 'sqlite', store: 'memory', cache: TRANSPARENCY_CACHE_CAPTURE });

    expect(report.hits).to.be.above(0);
  });

  it('fails a cache whose invalidations never reach its store', async () => {
    sinon.stub(CacheService.prototype, 'apply').resolves();

    const outcome: unknown = await cacheTransparency({ subject: cacheOrmSubject(), dialect: 'sqlite', store: 'memory', cache: TRANSPARENCY_CACHE, runs: 100, seed: 1, shrink: false }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(violationMessage(outcome), String(outcome)).to.include('with the cache and');
  });
});
