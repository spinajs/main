import 'mocha';
import { expect } from 'chai';
import { isCrash } from '../src/index.js';

describe('isCrash export', () => {
  it('is true only for an error carrying crash: true', () => {
    expect(isCrash(Object.assign(new Error('x'), { crash: true }))).to.eq(true);
    expect([isCrash(new Error('x')), isCrash(null), isCrash(undefined), isCrash('crash')]).to.deep.eq([false, false, false, false]);
  });
});
