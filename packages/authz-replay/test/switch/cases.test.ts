import 'mocha';

import { DecisionReplay } from '@spinajs/authz';
import { DI } from '@spinajs/di';

import { E2E_DIALECTS, withPostgres } from '../../../authz-testing/test/e2e/support/stack.js';
import { SWITCH_CASES } from './cases.js';
import { TrailStack, replayRacing } from './stack.js';

for (const kind of E2E_DIALECTS) {
  for (const c of SWITCH_CASES) {
    describe(`authz-replay on the trail, ${kind}: ${c.name}`, function () {
      this.timeout(120_000);
      const stack = new TrailStack(kind, (id) => DI.resolve(DecisionReplay).replay(id));

      before(async function () {
        await withPostgres(this, kind);
        await stack.before();
      });
      after(() => stack.after());

      it('answers from the authz-state trail as the case expects', async () => {
        const run = await c.run(stack);
        const report = await replayRacing(stack, run.id, run.race);
        if (report === undefined) throw new Error(`no record ${run.id}`);
        c.check(report);
      });
    });
  }
}
