import 'mocha';
import { expect } from 'chai';
import { TRANSPORTS, bootCacheApp, mainDriver, seed } from './support/app.js';
import { Invoice, Note } from './support/models.js';
import { timeRuns } from './support/timing.js';

const RUNS = 1000;

describe('the cost of a write', function () {
  this.timeout(300_000);

  for (const transport of TRANSPORTS) {
    it(`times ${RUNS} updates of a model that is not cacheable and of one that is, with ${transport}`, async () => {
      const app = await bootCacheApp({ transport });
      try {
        await seed();
        await Note.insert({ Id: 1, Body: 'x' });
        const untracked = await timeRuns(`${transport}: update, not cacheable`, RUNS, (i) => Note.update({ Body: `b${i}` }).where('Id', 1));
        const tracked = await timeRuns(`${transport}: update, cacheable`, RUNS, (i) => Invoice.update({ Total: i }).where('Id', 1));
        const inTransaction = await timeRuns(`${transport}: update, cacheable, in a transaction`, RUNS, (i) =>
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
