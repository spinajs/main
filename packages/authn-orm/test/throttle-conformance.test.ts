import 'mocha';

import { runThrottleConformance, throttleParams } from '@spinajs/authn-testing';

import { DB_KINDS, TestDb, bootDb, rawQuery } from './support/db.js';
import { QueryContext } from '@spinajs/orm';
import { throttleOn } from './support/throttle.js';

for (const kind of DB_KINDS) {
  describe(`AuthnThrottle over DbThrottleStore, conformance (${kind})`, function () {
    this.timeout(60000);

    let db: TestDb;

    before(async function () {
      db = await bootDb(this, kind, 'throttle_conf');
    });

    after(async () => {
      await db?.dispose();
    });

    runThrottleConformance(
      async (ctx) => {
        await rawQuery(db.driver, 'DELETE FROM throttle', [], QueryContext.Delete);
        const params = throttleParams(ctx.config);
        return { throttle: { throttle: await throttleOn(db.container, params), params } };
      },
      // A06 SR-05 makes 10,000 attempts; on a loaded shared postgres it can pass 300 s, and a timed-out case keeps
      // writing rows into the next cases.
      { title: `throttle conformance (${kind})`, timeoutMs: 900_000 },
    );
  });
}
