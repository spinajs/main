import 'mocha';
import { expect } from 'chai';
import { bootCacheApp, mainDriver, seed } from './support/app.js';
import { Invoice, Note } from './support/models.js';
import { timeRuns } from './support/timing.js';

const RUNS = 1000;
const BUSES = ['InProcessTagBus', 'DbTagBus'];

describe('the cost of a write', function () {
  this.timeout(300_000);

  for (const bus of BUSES) {
    it(`times ${RUNS} updates of a model that is not cacheable and of one that is, with ${bus}`, async () => {
      const app = await bootCacheApp({ cache: { bus } });
      try {
        await seed();
        await Note.insert({ Id: 1, Body: 'x' });
        const untracked = await timeRuns(`${bus}: update, not cacheable`, RUNS, (i) => Note.update({ Body: `b${i}` }).where('Id', 1));
        const tracked = await timeRuns(`${bus}: update, cacheable`, RUNS, (i) => Invoice.update({ Total: i }).where('Id', 1));
        const inTransaction = await timeRuns(`${bus}: update, cacheable, in a transaction`, RUNS, (i) =>
          mainDriver().transaction(async () => {
            await Invoice.update({ Total: i }).where('Id', 1);
          }),
        );

        expect([untracked, tracked, inTransaction].every((us) => us > 0)).to.eq(true);
      } finally {
        await app.dispose();
      }
    });
  }
});
