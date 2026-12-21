import 'mocha';
import { expect } from 'chai';
import { isCrash, safeStringify, WorkflowInt8Converter } from '../src/index.js';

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

  it('safeStringify gives JSON text, or undefined for what JSON cannot hold', () => {
    expect(safeStringify({ a: 1, b: [null, 'x'] })).to.equal('{"a":1,"b":[null,"x"]}');
    expect(safeStringify(undefined)).to.equal(undefined);
    expect(safeStringify(10n)).to.equal(undefined);
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(safeStringify(cycle)).to.equal(undefined);
  });

  it('isCrash is true only for crash === true on an object', () => {
    expect(isCrash({ crash: true })).to.equal(true);
    expect(isCrash(Object.assign(new Error('x'), { crash: true }))).to.equal(true);
    expect(isCrash({ crash: 'true' })).to.equal(false);
    expect(isCrash(null)).to.equal(false);
    expect(isCrash('crash')).to.equal(false);
  });
});
