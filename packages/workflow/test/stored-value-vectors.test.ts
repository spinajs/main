import 'mocha';
import { expect } from 'chai';
import { WorkflowInt8Converter } from '../src/models/converters.js';

describe('stored value helpers: fixed vectors', () => {
  it('WorkflowInt8Converter maps null and undefined to null and everything else through Number()', () => {
    const converter = new WorkflowInt8Converter();
    for (const direction of ['toDB', 'fromDB'] as const) {
      expect(converter[direction](null)).to.equal(null);
      expect(converter[direction](undefined)).to.equal(null);
      expect(converter[direction]('1700000000123')).to.equal(1700000000123);
      expect(converter[direction]('')).to.equal(0);
      expect(converter[direction]('abc')).to.be.NaN;
    }
  });
});
