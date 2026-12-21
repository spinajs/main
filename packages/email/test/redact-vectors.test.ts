import 'mocha';
import { expect } from 'chai';

import { redactError, redactText } from '../src/index.js';

describe('redactError vectors', () => {
  it('redacts a one-character secret everywhere in the message', () => {
    const out = redactError(new Error('banana a'), ['a']);
    expect(out.message).to.equal('b[redacted]n[redacted]n[redacted] [redacted]');
    expect(out.name).to.equal('Error');
  });

  it('replaces the longer of two overlapping secrets first', () => {
    const out = redactError(new Error('abc b'), ['b', 'ab']);
    expect(out.message).to.equal('[redacted]c [redacted]');
  });

  it('redacts a three-character secret raw and URI-encoded', () => {
    const out = redactError(new Error('p x/y q x%2Fy'), ['x/y']);
    expect(out.message).to.equal('p [redacted] q [redacted]');
  });

  it('redacts the error name', () => {
    const err = new Error('boom');
    err.name = 'sec-failure';
    const out = redactError(err, ['sec']);
    expect(out.name).to.equal('[redacted]-failure');
    expect(out.message).to.equal('boom');
  });

  it('turns a non-error value into an Error named Error', () => {
    const out = redactError('ab and ab', ['ab']) as Error;
    expect(out).to.be.instanceOf(Error);
    expect(out.name).to.equal('Error');
    expect(out.message).to.equal('[redacted] and [redacted]');
  });

  it('returns the same value for no secret or only empty secrets', () => {
    const err = new Error('keep');
    expect(redactError(err, undefined)).to.equal(err);
    expect(redactError(err, [])).to.equal(err);
    expect(redactError(err, ['', ''])).to.equal(err);
  });

  it('redactText keeps working with short secrets', () => {
    expect(redactText('a1b2', ['1', '2'])).to.equal('a[redacted]b[redacted]');
  });
});
