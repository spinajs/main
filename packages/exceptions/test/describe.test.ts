import { expect } from 'chai';
import { describeError, errorClassOf, errorCode, errorMessage, InvalidOption, isCrash, isErrorOf, someCause, toError } from '../src/index.js';

// A second copy of a class, as the cjs and the mjs build of one package each define it.
const otherCopy = () => {
  class InvalidOption extends Error {}
  class Narrower extends InvalidOption {}
  return { InvalidOption, Narrower };
};

const throwing = new Proxy(new Error('secret'), {
  get() {
    throw new Error('getter');
  },
});

describe('error description helpers', () => {
  describe('errorClassOf', () => {
    it('gives the name of a built-in error', () => {
      expect(errorClassOf(new TypeError('x'))).to.eq('TypeError');
    });

    it('gives the class of a subclass that leaves name as Error', () => {
      expect(errorClassOf(new InvalidOption('x'))).to.eq('InvalidOption');
    });

    it('prefers a name the error set over its constructor', () => {
      const err = new Error('x');
      err.name = 'AbortError';
      expect(errorClassOf(err)).to.eq('AbortError');
    });

    it('gives the typeof of a non-Error and never its content', () => {
      expect(errorClassOf('the password')).to.eq('string');
      expect(errorClassOf({ name: 'Fake', message: 'm' })).to.eq('object');
      expect(errorClassOf(undefined)).to.eq('undefined');
      expect(errorClassOf(null)).to.eq('null');
    });

    it('does not throw on an error whose getters throw', () => {
      expect(errorClassOf(throwing)).to.eq('Error');
    });
  });

  describe('errorMessage', () => {
    it('gives the message of an Error', () => {
      expect(errorMessage(new InvalidOption('bad key'))).to.eq('bad key');
    });

    it('gives a string as is and a primitive through String()', () => {
      expect(errorMessage('boom')).to.eq('boom');
      expect(errorMessage(42)).to.eq('42');
      expect(errorMessage(undefined)).to.eq('undefined');
      expect(errorMessage(null)).to.eq('null');
    });

    it('gives only the tag of an object, not its contents or its own toString', () => {
      expect(errorMessage({ token: 'secret', toString: () => 'secret' })).to.eq('[object Object]');
      expect(errorMessage([1, 2])).to.eq('[object Array]');
    });

    it('does not throw on an error whose getters throw', () => {
      expect(errorMessage(throwing)).to.eq('unprintable error');
    });

    it('gives the messages of the errors in an AggregateError that has none', () => {
      const refused = [new Error('connect ECONNREFUSED ::1:61614'), new Error('connect ECONNREFUSED 127.0.0.1:61614')];
      expect(errorMessage(new AggregateError(refused))).to.eq('connect ECONNREFUSED ::1:61614; connect ECONNREFUSED 127.0.0.1:61614');
      expect(errorMessage(new AggregateError(refused, 'no address answered'))).to.eq('no address answered');
      expect(errorMessage(new AggregateError([]))).to.eq('');
    });

    it('leaves out the errors of an AggregateError that have no message', () => {
      expect(errorMessage(new AggregateError([new Error(''), new Error('')]))).to.eq('');
      expect(errorMessage(new AggregateError([new AggregateError([new Error('a')]), new Error('b')]))).to.eq('b');
    });

    it('does not follow an AggregateError that holds itself', () => {
      const own = new AggregateError([]);
      own.errors.push(own, throwing);
      expect(errorMessage(own)).to.eq('unprintable error');
    });
  });

  describe('describeError', () => {
    it('prefixes an Error with its class', () => {
      expect(describeError(new RangeError('out'))).to.eq('RangeError: out');
      expect(describeError(new InvalidOption('bad key'))).to.eq('InvalidOption: bad key');
    });

    it('gives the class alone for an empty message', () => {
      expect(describeError(new TypeError())).to.eq('TypeError');
    });

    it('gives the message alone with withClass: false', () => {
      expect(describeError(new RangeError('out'), { withClass: false })).to.eq('out');
    });

    it('describes a non-Error without a class', () => {
      expect(describeError('boom')).to.eq('boom');
      expect(describeError({ a: 1 })).to.eq('[object Object]');
    });
  });

  describe('toError', () => {
    it('returns an Error itself', () => {
      const err = new InvalidOption('x');
      expect(toError(err)).to.eq(err);
    });

    it('wraps a non-Error in an Error carrying its description only', () => {
      const wrapped = toError({ token: 'secret' });
      expect(wrapped).to.be.instanceOf(Error);
      expect(wrapped.message).to.eq('[object Object]');
      expect(wrapped.cause).to.eq(undefined);
      expect(toError('boom').message).to.eq('boom');
    });
  });

  describe('isErrorOf', () => {
    it('matches an instance and an instance of a subclass', () => {
      class Narrower extends InvalidOption {}
      expect(isErrorOf(new InvalidOption('x'), InvalidOption)).to.eq(true);
      expect(isErrorOf(new Narrower('x'), InvalidOption)).to.eq(true);
    });

    it('matches an error of another copy of the class, and of its subclasses', () => {
      const copy = otherCopy();
      expect(isErrorOf(new copy.InvalidOption('x'), InvalidOption)).to.eq(true);
      expect(isErrorOf(new copy.Narrower('x'), InvalidOption)).to.eq(true);
    });

    it('does not match an unrelated class or a mere name field', () => {
      const fake = new Error('x');
      fake.name = 'InvalidOption';
      expect(isErrorOf(new TypeError('x'), InvalidOption)).to.eq(false);
      expect(isErrorOf(fake, InvalidOption)).to.eq(false);
      expect(isErrorOf({ name: 'InvalidOption' }, InvalidOption)).to.eq(false);
      expect(isErrorOf(null, InvalidOption)).to.eq(false);
      expect(isErrorOf('InvalidOption', InvalidOption)).to.eq(false);
    });

    it('does not throw on an error whose getters throw', () => {
      expect(isErrorOf(throwing, InvalidOption)).to.eq(false);
    });
  });

  describe('errorCode', () => {
    it('gives a string code', () => {
      expect(errorCode(Object.assign(new Error('x'), { code: 'ENOTFOUND' }))).to.eq('ENOTFOUND');
      expect(errorCode({ code: 'E1' })).to.eq('E1');
    });

    it('gives undefined for a missing or non-string code and for non-objects', () => {
      expect(errorCode(new Error('x'))).to.eq(undefined);
      expect(errorCode({ code: 42 })).to.eq(undefined);
      expect(errorCode(null)).to.eq(undefined);
      expect(errorCode('ENOTFOUND')).to.eq(undefined);
    });

    it('does not throw on an error whose getters throw', () => {
      expect(errorCode(throwing)).to.eq(undefined);
    });
  });

  describe('someCause', () => {
    const deadlock = (err: Record<string, unknown>): boolean => err.code === '40P01';

    it('looks at the error and at what it wraps, by inner or cause', () => {
      const native = Object.assign(new Error('x'), { code: '40P01' });
      expect(someCause(native, deadlock)).to.eq(true);
      expect(someCause(new InvalidOption('outer', native), deadlock)).to.eq(true);
      expect(someCause(new Error('outer', { cause: { inner: native } }), deadlock)).to.eq(true);
      expect(someCause(new InvalidOption('outer', new Error('other')), deadlock)).to.eq(false);
    });

    it('stops after five errors, also in a cycle', () => {
      const chain = (length: number): unknown => (length === 0 ? { code: '40P01' } : { inner: chain(length - 1) });
      const cycle: { inner?: unknown } = {};
      cycle.inner = cycle;
      expect(someCause(chain(4), deadlock)).to.eq(true);
      expect(someCause(chain(5), deadlock)).to.eq(false);
      expect(someCause(cycle, deadlock)).to.eq(false);
    });

    it('is false for a non-object and for an error whose getters throw', () => {
      for (const err of [null, undefined, '40P01', 40, throwing]) expect(someCause(err, deadlock)).to.eq(false);
    });
  });

  describe('isCrash', () => {
    it('is true only for crash: true', () => {
      expect(isCrash(Object.assign(new Error('x'), { crash: true }))).to.eq(true);
      expect(isCrash({ crash: true })).to.eq(true);
      expect(isCrash({ crash: 'true' })).to.eq(false);
      expect(isCrash(new Error('x'))).to.eq(false);
      expect(isCrash(null)).to.eq(false);
      expect(isCrash(undefined)).to.eq(false);
      expect(isCrash('crash')).to.eq(false);
    });

    it('does not throw on an error whose getters throw', () => {
      expect(isCrash(throwing)).to.eq(false);
    });
  });
});
