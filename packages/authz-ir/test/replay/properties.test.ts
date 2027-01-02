import 'mocha';
import { expect } from 'chai';
import fc from 'fast-check';

import { IREvaluator } from '../../src/index.js';
import { completedSource, completion, gapSelection, gappedSource, irAndTuples } from './arbitraries.js';

describe('replay properties', function () {
  this.timeout(60_000);

  // P2: Kleene soundness: a determinate truth with gap reads equals the truth of any completion.
  it('a determinate truth with gap reads equals the truth of any completion', async () => {
    let determinate = 0;
    await fc.assert(
      fc.asyncProperty(irAndTuples(), gapSelection(), completion(), async (w, gaps, fill) => {
        const input = { principal: w.principal, permission: 'doc:view', resource: { type: 'doc', id: 'd1' } };
        const partial = await new IREvaluator(w.ir, gappedSource(w, gaps)).check(input);
        if (partial.truth === 'unknown') return;
        determinate++;
        const full = await new IREvaluator(w.ir, completedSource(w, gaps, fill)).check(input);
        expect(full.truth).to.equal(partial.truth);
      }),
      { numRuns: 300 },
    );
    expect(determinate).to.be.greaterThan(30);
  });
});
