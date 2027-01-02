import { expect } from 'chai';
import { backoffDelayMs } from '../src/index.js';

describe('backoffDelayMs', () => {
  it('waits nothing below free, then doubles up to the cap', () => {
    const p = { free: 5, baseDelayMs: 1000, maxDelayMs: 60_000 };
    expect([1, 4, 5, 6, 7, 10, 11, 40].map((n) => backoffDelayMs(p, n))).to.deep.equal([0, 0, 1000, 2000, 4000, 32_000, 60_000, 60_000]);
  });
});
