import 'mocha';
import { expect } from 'chai';
import { RouteAnsweredInPlace, RouteClientGone, proceedUnlessGone } from '../src/index.js';

describe('proceedUnlessGone', () => {
  it('gives the outcome of the route', async () => {
    const outcome = { reply: null };
    expect(await proceedUnlessGone(() => Promise.resolve(outcome))).to.eq(outcome);
  });

  it('gives undefined when the client went away or the request was answered in place of the route', async () => {
    for (const gone of [new RouteClientGone({ beforeRoute: true }), new RouteAnsweredInPlace()]) {
      expect(await proceedUnlessGone(() => Promise.reject(gone)), gone.message).to.eq(undefined);
    }
  });

  it('throws any other error', async () => {
    const boom = new Error('boom');
    expect(await proceedUnlessGone(() => Promise.reject(boom)).catch((err: unknown) => err)).to.eq(boom);
  });
});
