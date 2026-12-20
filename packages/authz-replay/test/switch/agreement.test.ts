import { expect } from 'chai';
import 'mocha';

import { replayAgreement, replayAgreementRuns } from '@spinajs/authz-testing';
import { DecisionReplay } from '@spinajs/authz';
import { DI } from '@spinajs/di';

import { E2E_DIALECTS, withPostgres } from '../../../authz-testing/test/e2e/support/stack.js';
import { AuthzDecisionReplay } from '../../src/index.js';
import { TrailStack } from './stack.js';

for (const kind of E2E_DIALECTS) {
  describe(`replayAgreement (P4) on the authz-state trail, ${kind}`, function () {
    this.timeout(1_800_000);
    // The registered DecisionReplay, as the route and the P4 run of authz-testing resolve it from R-04a on.
    const stack = new TrailStack(kind, (id) => {
      const replay = DI.resolve(DecisionReplay);
      expect(replay).to.be.instanceOf(AuthzDecisionReplay);
      return replay.replay(id);
    });

    before(async function () {
      await withPostgres(this, kind);
      await stack.before();
    });
    after(() => stack.after());

    for (const captureInputs of [false, true]) {
      it(`${captureInputs ? 'with' : 'without'} captured inputs: evidence ${captureInputs ? 'inputs-hash' : 'outcome'}`, async () => {
        stack.seen = { allow: 0, assignment: 0, tuple: 0, column: 0 };
        await replayAgreement({ fixture: stack, captureInputs });
        if (replayAgreementRuns() >= 50) expect(Object.values(stack.seen).every((n) => n > 0), JSON.stringify(stack.seen)).to.equal(true);
      });
    }
  });
}
