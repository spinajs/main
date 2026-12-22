import 'mocha';
import { expect } from 'chai';
import { EpochMsConverter, Int8Converter } from '../src/index.js';

describe('stored value helpers: fixed vectors', () => {
  const converter = new Int8Converter();

  it('Int8Converter maps null and undefined to null and everything else through Number()', () => {
    for (const direction of ['toDB', 'fromDB'] as const) {
      expect(converter[direction](null)).to.equal(null);
      expect(converter[direction](undefined)).to.equal(null);
      expect(converter[direction]('1700000000123')).to.equal(1700000000123);
      expect(converter[direction](42)).to.equal(42);
      expect(converter[direction]('')).to.equal(0);
      expect(converter[direction]('abc')).to.be.NaN;
    }
    expect(new EpochMsConverter().fromDB('7')).to.equal(7);
  });
});
