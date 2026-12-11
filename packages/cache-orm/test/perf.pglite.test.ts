import 'mocha';
import { expect } from 'chai';
import '@spinajs/orm-pglite';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';
import { bootCacheApp, seed } from './support/app.js';
import { Invoice } from './support/models.js';
import { timeRuns } from './support/timing.js';

const RUNS = 300;

describe('.cache() cost on PGlite', function () {
  this.timeout(180_000);

  let app: TestApp;
  let database: TestDatabase;

  before(async () => {
    database = await createTestDatabase({ connection: 'main' });
    app = await bootCacheApp({ db: { DefaultConnection: 'main', Connections: [database.config] } });
    await seed();
  });

  after(async () => {
    await app.dispose();
    await database.dispose();
  });

  it(`times ${RUNS} uncached lists, ${RUNS} misses and ${RUNS} hits`, async () => {
    const uncached = await timeRuns('uncached list', RUNS, (i) => Invoice.where('customer_id', 1).where('Total', '>=', -i).orderBy('Id'));
    const miss = await timeRuns('.cache() miss', RUNS, (i) => Invoice.where('customer_id', 1).where('Total', '>=', -i).orderBy('Id').cache({ ttl: '1m' }));
    const hit = await timeRuns('.cache() hit', RUNS, () => Invoice.where('customer_id', 1).where('Total', '>=', -1).orderBy('Id').cache({ ttl: '1m' }));

    expect([uncached, miss, hit].every((us) => us > 0)).to.eq(true);
  });
});
