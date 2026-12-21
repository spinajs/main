import { expect } from 'chai';
import { parseDuration } from '../src/index.js';

describe('parseDuration', () => {
  it('is the shared parser, still exported by the package', () => {
    expect(parseDuration('10s')).to.eq(10_000);
    expect(parseDuration(2500)).to.eq(2500);
  });
});
