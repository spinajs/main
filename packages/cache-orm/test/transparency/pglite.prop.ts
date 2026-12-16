import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { cacheTransparency } from '@spinajs/testing-orm/cache-transparency';
import { KILLS } from './kills.js';
import { cacheOrmSubject, TRANSPARENCY_CACHE } from './subject.js';

describe('cache transparency on PGlite', function () {
  this.timeout(0);

  afterEach(() => sinon.restore());

  for (const store of ['memory', 'tiered'] as const) {
    it(`pglite ${store}: a cached read answers what an uncached read answers`, async () => {
      const report = await cacheTransparency({ subject: cacheOrmSubject(), dialect: 'pglite', store, cache: TRANSPARENCY_CACHE, examples: Object.values(KILLS) });

      expect(report.reads).to.be.at.least(report.runs);
      expect(report.hits).to.be.above(0);
      // The kill examples hold three reads; more means a generated overlap was held too.
      expect(report.overlaps).to.be.above(3);
    });
  }
});
