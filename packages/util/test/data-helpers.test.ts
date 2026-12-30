import { expect } from 'chai';
import { runInNewContext } from 'node:vm';
import {
  asciiLower,
  asPlainObject,
  asString,
  chunk,
  compareCodePoints,
  compareStrings,
  deepFreeze,
  escapeHtml,
  getOwnPath,
  holdsLossyNumber,
  isFiniteNumber,
  isNonNegativeInt,
  isPathPrefix,
  isStringArray,
  isUnsafeKey,
  isValidDate,
  jsonParse,
  jsonStringify,
  jsonValue,
  parseIsoInstant,
  quote,
  replacer,
  reviver,
  sortedUnique,
  stableStringify,
  thenMaybe,
  toEpochMs,
  toFiniteNumber,
  truncate,
  UNSAFE_KEYS,
  unsafeKeyIn,
  withoutOwnPath,
  withOwnPath,
} from '../src/index.js';

const otherRealm = <T>(code: string): T => runInNewContext(code) as T;

describe('string helpers', () => {
  it('asciiLower folds ASCII letters only', () => {
    expect(asciiLower('AbC-Z09')).to.equal('abc-z09');
    // The Kelvin sign and the dotted capital I stay as they are.
    expect(asciiLower('Kİ')).to.equal('Kİ');
  });

  it('escapeHtml escapes the five HTML-special characters', () => {
    expect(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`)).to.equal('&#60;a href=&#34;x&#34;&#62;Tom &#38; &#39;Jerry&#39;&#60;/a&#62;');
    expect(escapeHtml('plain')).to.equal('plain');
  });

  it('compareCodePoints puts characters above U+FFFF after U+E000-U+FFFF', () => {
    expect(['\u{1F600}', '｡', 'a'].sort(compareCodePoints)).to.deep.equal(['a', '｡', '\u{1F600}']);
    expect(compareCodePoints('ab', 'a')).to.be.greaterThan(0);
    expect(compareCodePoints('a', 'a')).to.equal(0);
    expect(compareCodePoints('a퟿', 'a𐀀')).to.be.lessThan(0);
  });

  it('quote JSON-quotes strings and never throws', () => {
    expect(quote('a"b')).to.equal('"a\\"b"');
    expect(quote(1)).to.equal('1');
    expect(quote(undefined)).to.equal('undefined');
    expect(quote(Symbol('s'))).to.equal('Symbol(s)');
    expect(quote(Object.create(null))).to.equal('[object Object]');
  });

  it('truncate with codePoints never splits a surrogate pair', () => {
    const s = '\u{1F600}\u{1F601}\u{1F602}';
    expect(truncate(s, 3, '…', { codePoints: true })).to.equal(s);
    expect(truncate(s, 2, '…', { codePoints: true })).to.equal('\u{1F600}…');
    expect(truncate(s, 1, '…', { codePoints: true })).to.equal('…');
    expect(truncate(s, 0, '…', { codePoints: true })).to.equal('');
    expect(truncate('abcdef', 4, '..', { codePoints: true })).to.equal('ab..');
    // Code-unit mode is unchanged.
    expect(truncate('the quick brown fox', 9)).to.equal('the quic…');
  });
});

describe('array helpers', () => {
  it('chunk accepts a readonly array', () => {
    const items: readonly number[] = Object.freeze([1, 2, 3]);
    expect(chunk(items, 2)).to.deep.equal([[1, 2], [3]]);
  });

  it('sortedUnique sorts and drops duplicates', () => {
    expect(sortedUnique(['b', 'a', 'b', 'c', 'a'])).to.deep.equal(['a', 'b', 'c']);
    expect(sortedUnique(new Set([3, 1, 2]))).to.deep.equal([1, 2, 3]);
    expect(sortedUnique(['\u{1F600}', '｡', '｡'], compareCodePoints)).to.deep.equal(['｡', '\u{1F600}']);
    expect(sortedUnique(['B', 'b', 'a'], (x, y) => compareStrings(x.toLowerCase(), y.toLowerCase()))).to.have.length(2);
  });
});

describe('type guards', () => {
  it('isStringArray', () => {
    expect(isStringArray(['a', ''])).to.be.true;
    expect(isStringArray([])).to.be.true;
    expect(isStringArray(['a', 1])).to.be.false;
    expect(isStringArray('a')).to.be.false;
    expect(isStringArray(['a', ''], { nonEmpty: true })).to.be.false;
    expect(isStringArray(['a'], { nonEmpty: true })).to.be.true;
  });

  it('isFiniteNumber and isNonNegativeInt', () => {
    expect(isFiniteNumber(1.5)).to.be.true;
    expect(isFiniteNumber(NaN)).to.be.false;
    expect(isFiniteNumber(Infinity)).to.be.false;
    expect(isFiniteNumber('1')).to.be.false;
    expect(isNonNegativeInt(0)).to.be.true;
    expect(isNonNegativeInt(7)).to.be.true;
    expect(isNonNegativeInt(-1)).to.be.false;
    expect(isNonNegativeInt(1.5)).to.be.false;
    expect(isNonNegativeInt(2 ** 53)).to.be.false;
    expect(isNonNegativeInt('1')).to.be.false;
  });

  it('asPlainObject and asString', () => {
    const row = { a: 1 };
    expect(asPlainObject(row)).to.equal(row);
    expect(asPlainObject([])).to.be.undefined;
    expect(asPlainObject(null)).to.be.undefined;
    expect(asPlainObject('a')).to.be.undefined;
    expect(asString('')).to.equal('');
    expect(asString(1)).to.be.undefined;
  });

  it('toFiniteNumber reads numbers and numeric strings', () => {
    expect(toFiniteNumber(1.5)).to.equal(1.5);
    expect(toFiniteNumber(' 12.25 ')).to.equal(12.25);
    expect(toFiniteNumber('1e3')).to.equal(1000);
    expect(toFiniteNumber('')).to.be.undefined;
    expect(toFiniteNumber('  ')).to.be.undefined;
    expect(toFiniteNumber('12 rows')).to.be.undefined;
    expect(toFiniteNumber(NaN)).to.be.undefined;
    expect(toFiniteNumber('Infinity')).to.be.undefined;
    expect(toFiniteNumber(null)).to.be.undefined;
    expect(toFiniteNumber(true)).to.be.undefined;
  });
});

describe('dates', () => {
  it('toEpochMs and isValidDate accept Dates from another realm', () => {
    const foreign = otherRealm<Date>('new Date(1000)');
    expect(foreign instanceof Date).to.be.false;
    expect(toEpochMs(foreign)).to.equal(1000);
    expect(isValidDate(foreign)).to.be.true;
    expect(toEpochMs(new Date(NaN))).to.be.undefined;
    expect(isValidDate(new Date(NaN))).to.be.false;
    expect(toEpochMs(1000)).to.be.undefined;
    expect(toEpochMs({ getTime: () => 1 })).to.be.undefined;
  });

  it('parseIsoInstant reads zoned instants', () => {
    expect(parseIsoInstant('2030-01-02T03:04:05Z')?.toISOString()).to.equal('2030-01-02T03:04:05.000Z');
    expect(parseIsoInstant('2030-01-02T03:04Z')?.toISOString()).to.equal('2030-01-02T03:04:00.000Z');
    expect(parseIsoInstant('2030-01-02T03:04:05.678+01:30')?.toISOString()).to.equal('2030-01-02T01:34:05.678Z');
    expect(parseIsoInstant('2030-01-02T03:04:05.1Z')?.toISOString()).to.equal('2030-01-02T03:04:05.100Z');
    expect(parseIsoInstant('2030-01-02T03:04:05.123456789Z')?.toISOString()).to.equal('2030-01-02T03:04:05.123Z');
    expect(parseIsoInstant('2028-02-29T00:00:00Z')?.toISOString()).to.equal('2028-02-29T00:00:00.000Z');
    expect(parseIsoInstant('0050-01-01T00:00:00Z')?.getUTCFullYear()).to.equal(50);
  });

  it('parseIsoInstant refuses roll-over, missing zones and other forms', () => {
    for (const text of [
      '2026-02-29T00:00:00Z',
      '2026-02-30T00:00:00Z',
      '2026-13-01T00:00:00Z',
      '2026-01-01T24:00:00Z',
      '2026-01-01T23:60:00Z',
      '2026-01-01T23:59:60Z',
      '2026-01-01T00:00:00+24:00',
      '2026-01-01T00:00:00+01:60',
      '2026-01-01T00:00:00',
      '2026-01-01t00:00:00z',
      '2026-01-01',
      'Thu, 01 Jan 2026 00:00:00 GMT',
      '1767225600000',
      ' 2026-01-01T00:00:00Z',
      '',
    ]) {
      expect(parseIsoInstant(text), text).to.be.undefined;
    }
    expect(parseIsoInstant(123)).to.be.undefined;
  });

  it('parseIsoInstant reads a bare date only when asked', () => {
    expect(parseIsoInstant('2030-01-02', { dateOnly: true })?.toISOString()).to.equal('2030-01-02T00:00:00.000Z');
    expect(parseIsoInstant('2026-02-30', { dateOnly: true })).to.be.undefined;
  });
});

describe('maybe-async helpers', () => {
  it('thenMaybe stays synchronous for a plain value', () => {
    expect(thenMaybe(2, (n) => n * 2)).to.equal(4);
  });
});

describe('object helpers ( data )', () => {

  it('UNSAFE_KEYS and isUnsafeKey', () => {
    expect([...UNSAFE_KEYS].sort()).to.deep.equal(['__proto__', 'constructor', 'prototype']);
    expect(isUnsafeKey('__proto__')).to.be.true;
    expect(isUnsafeKey('name')).to.be.false;
    expect(isUnsafeKey(Symbol('__proto__'))).to.be.false;
  });

  it('getOwnPath reads own properties and refuses unsafe segments', () => {
    const data = { a: { b: [10, 20] }, 'x.y': 1 };
    expect(getOwnPath(data, 'a.b.1')).to.equal(20);
    expect(getOwnPath(data, ['x.y'])).to.equal(1);
    expect(getOwnPath(data, 'a.c')).to.be.undefined;
    expect(getOwnPath(data, 'a.b.length')).to.equal(2);
    expect(getOwnPath(data, 'toString')).to.be.undefined;
    expect(getOwnPath(data, 'constructor.name')).to.be.undefined;
    expect(getOwnPath(JSON.parse('{"__proto__":{"x":1}}'), '__proto__.x')).to.be.undefined;
    expect(getOwnPath('abc', 'length')).to.be.undefined;
  });

  it('deepFreeze with skipDates leaves Dates unfrozen', () => {
    const v = deepFreeze({ at: new Date(0), list: [{ n: 1 }] }, { skipDates: true });
    expect(Object.isFrozen(v)).to.be.true;
    expect(Object.isFrozen(v.list[0])).to.be.true;
    expect(Object.isFrozen(v.at)).to.be.false;
    const all = deepFreeze({ at: new Date(0) });
    expect(Object.isFrozen(all.at)).to.be.true;
  });
});

describe('unsafeKeyIn and isPathPrefix', () => {
  it('unsafeKeyIn finds an unsafe own key at any depth of objects and arrays', () => {
    expect(unsafeKeyIn({ a: { b: [1, { constructor: 1 }] } })).to.equal('constructor');
    expect(unsafeKeyIn([{ prototype: null }])).to.equal('prototype');
    expect(unsafeKeyIn({ a: { b: 'c' }, list: [1, 'x'] })).to.be.undefined;
    expect(unsafeKeyIn(null)).to.be.undefined;
    expect(unsafeKeyIn('__proto__')).to.be.undefined;
  });

  it('unsafeKeyIn finds an own __proto__ key made by JSON.parse, not the inherited one', () => {
    expect(unsafeKeyIn({})).to.be.undefined;
    expect(unsafeKeyIn(JSON.parse('{"a":{"__proto__":{"x":1}}}'))).to.equal('__proto__');
  });

  it('unsafeKeyIn walks a cycle or a shared value once', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(unsafeKeyIn(cyclic)).to.be.undefined;
    const shared = { x: 1 };
    expect(unsafeKeyIn({ a: shared, b: shared, c: [cyclic] })).to.be.undefined;
    cyclic.prototype = 1;
    expect(unsafeKeyIn({ c: [cyclic] })).to.equal('prototype');
  });

  it('isPathPrefix', () => {
    expect(isPathPrefix([], [])).to.be.true;
    expect(isPathPrefix([], ['a'])).to.be.true;
    expect(isPathPrefix(['a'], ['a', 'b'])).to.be.true;
    expect(isPathPrefix(['a', 'b'], ['a', 'b'])).to.be.true;
    expect(isPathPrefix(['a', 'b', 'c'], ['a', 'b'])).to.be.false;
    expect(isPathPrefix(['a', 'x'], ['a', 'b'])).to.be.false;
    expect(isPathPrefix(['a'], ['ab'])).to.be.false;
  });
});

describe('withOwnPath and withoutOwnPath', () => {
  const source = () => ({ mail: { from: 'a@x', smtp: { port: 25 } }, other: { list: [1] }, 'mail.from': 'literal' });

  it('withOwnPath sets a value, copies the objects on the way and keeps the rest by reference', () => {
    const from = source();
    const out = withOwnPath(from, 'mail.smtp.port', 587);
    expect(out.mail.smtp.port).to.equal(587);
    expect(from.mail.smtp.port).to.equal(25);
    expect(out).to.not.equal(from);
    expect(out.mail).to.not.equal(from.mail);
    expect(out.mail.smtp).to.not.equal(from.mail.smtp);
    expect(out.other).to.equal(from.other);
    expect(out['mail.from']).to.equal('literal');
    expect(from).to.deep.equal(source());
  });

  it('withOwnPath creates missing objects and replaces an array or a scalar on the way by {}', () => {
    expect(withOwnPath({}, ['a', 'b'], 1)).to.deep.equal({ a: { b: 1 } });
    expect(withOwnPath({ a: [1, 2] }, 'a.b', 1)).to.deep.equal({ a: { b: 1 } });
    expect(withOwnPath({ a: 'text' }, 'a.b.c', 1)).to.deep.equal({ a: { b: { c: 1 } } });
    expect(withOwnPath({ a: null }, 'a.b', 1)).to.deep.equal({ a: { b: 1 } });
  });

  it('withOwnPath treats a one-segment list as a literal key', () => {
    const out = withOwnPath(source(), ['mail.from'], 'changed');
    expect(out['mail.from']).to.equal('changed');
    expect(out.mail.from).to.equal('a@x');
  });

  it('withOwnPath does not follow an inherited member', () => {
    const out = withOwnPath({} as Record<string, unknown>, 'toString.x', 1);
    expect(Object.hasOwn(out, 'toString')).to.be.true;
    expect(out.toString).to.deep.equal({ x: 1 });
  });

  it('withOwnPath throws for an empty path or an unsafe segment', () => {
    expect(() => withOwnPath({}, '', 1)).to.throw(TypeError, 'withOwnPath: the path is empty');
    expect(() => withOwnPath({}, [], 1)).to.throw(TypeError, 'withOwnPath: the path is empty');
    expect(() => withOwnPath({}, 'a.__proto__.polluted', 1)).to.throw(TypeError, 'withOwnPath: the path a.__proto__.polluted holds the unsafe segment __proto__');
    expect(() => withOwnPath({}, ['constructor'], 1)).to.throw(TypeError, /unsafe segment constructor/);
    expect(({} as Record<string, unknown>).polluted).to.be.undefined;
  });

  it('withoutOwnPath removes a value and copies only the objects on the way', () => {
    const from = source();
    const out = withoutOwnPath(from, 'mail.smtp.port');
    expect(out.mail.smtp).to.deep.equal({});
    expect(from.mail.smtp.port).to.equal(25);
    expect(out.mail).to.not.equal(from.mail);
    expect(out.other).to.equal(from.other);
    expect(Object.keys(withoutOwnPath(from, 'mail'))).to.deep.equal(['other', 'mail.from']);
  });

  it('withoutOwnPath treats a one-segment list as a literal key', () => {
    const out = withoutOwnPath(source(), ['mail.from']);
    expect(Object.hasOwn(out, 'mail.from')).to.be.false;
    expect(out.mail.from).to.equal('a@x');
  });

  it('withoutOwnPath gives a shallow copy for a path that is not there', () => {
    const from = source();
    for (const path of ['mail.smtp.host', 'mail.from.length', 'missing.x', 'other.list.0', 'toString']) {
      const out = withoutOwnPath(from, path);
      expect(out, path).to.not.equal(from);
      expect(out, path).to.deep.equal(from);
      expect(out.mail, path).to.equal(from.mail);
      expect(out.other, path).to.equal(from.other);
    }
  });

  it('withoutOwnPath throws for an empty path or an unsafe segment', () => {
    expect(() => withoutOwnPath({}, '')).to.throw(TypeError, 'withoutOwnPath: the path is empty');
    expect(() => withoutOwnPath({}, 'prototype')).to.throw(TypeError, 'withoutOwnPath: the path prototype holds the unsafe segment prototype');
  });
});

describe('JSON helpers', () => {
  it('replacer and reviver round-trip Dates, also inside Maps', () => {
    const src = { at: new Date(5), bad: new Date(NaN), m: new Map([['k', new Date(6)]]), s: 'plain' };
    const text = jsonStringify(src);
    expect(JSON.parse(text).at).to.deep.equal({ dataType: 'Date', value: '1970-01-01T00:00:00.005Z' });
    const back = jsonParse<{ at: Date; bad: Date; m: Map<string, Date>; s: string }>(text);
    expect(back.at).to.be.instanceOf(Date);
    expect(back.at.getTime()).to.equal(5);
    expect(Number.isNaN(back.bad.getTime())).to.be.true;
    expect(back.m.get('k')?.getTime()).to.equal(6);
    expect(back.s).to.equal('plain');
  });

  it('replacer called without a holder still tags Map and Set', () => {
    expect(replacer('', new Set([1]))).to.deep.equal({ dataType: 'Set', value: [1] });
    expect(replacer('', '2020-01-01T00:00:00.000Z')).to.equal('2020-01-01T00:00:00.000Z');
    expect(reviver('', { dataType: 'Date', value: '2020-01-01T00:00:00.000Z' })).to.be.instanceOf(Date);
  });

  it('holdsLossyNumber finds a number with more than 15 significant digits or outside the normal range of a double', () => {
    for (const n of ['12345678901234567891', '9007199254740993', '-0.12345678901234567', '1234567890123456000000000000', '1.234567890123456E5', '1000000000000001', '1e400', '-1E+400', '1e-400', '5e-324']) {
      expect(holdsLossyNumber(n), n).to.equal(true);
      expect(holdsLossyNumber(`{"a":[1,{"b":${n}}],"c":"x"}`), n).to.equal(true);
    }
    for (const n of ['0', '-0', '-0.00000000000000000000', '7', '1.50', '123456789.012345', '100000000000000000000000000000', '0.000000000000000000001', '1.5e300', '1e-300', '1.000000000000000000000e-00000000000000000000005', '0e999']) {
      expect(holdsLossyNumber(n), n).to.equal(false);
      expect(holdsLossyNumber(`[true,null,${n}]`), n).to.equal(false);
    }
  });

  it('holdsLossyNumber leaves the digits inside strings and keys out', () => {
    const digits = '12345678901234567891';
    expect(holdsLossyNumber(JSON.stringify({ [digits]: digits, a: [`"${digits}`, `\\"${digits}\\`, `\\\\${digits}`] }))).to.equal(false);
    expect(holdsLossyNumber(`{"a":"\\\\","b":${digits}}`)).to.equal(true);
    expect(holdsLossyNumber(`{"a":"\\"","b":${digits}}`)).to.equal(true);
    expect(holdsLossyNumber('')).to.equal(false);
    expect(holdsLossyNumber('""')).to.equal(false);
  });

  it('holdsLossyNumber reads text of any length in linear time', () => {
    expect(holdsLossyNumber(JSON.stringify('x'.repeat(16_000_000)))).to.equal(false);
    expect(holdsLossyNumber(JSON.stringify('\n'.repeat(8_000_000)))).to.equal(false);
    expect(holdsLossyNumber(`[1.${'0'.repeat(1_000_000)}1]`)).to.equal(true);
    expect(holdsLossyNumber(`[1${'0'.repeat(300)}.${'0'.repeat(1_000_000)}]`)).to.equal(false);
  });

  it('stableStringify sorts keys and matches JSON.stringify otherwise', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 3, c: 4 }] })).to.equal('{"a":[2,{"c":4,"d":3}],"b":1}');
    expect(stableStringify({ b: 1, a: 2 })).to.equal(stableStringify({ a: 2, b: 1 }));
    const value = { u: undefined, f: () => 1, list: [undefined, () => 1, NaN, Infinity], at: new Date(0), s: 'x"y', n: null, boxed: new Number(1) };
    expect(stableStringify(value)).to.equal(JSON.stringify({ at: value.at, boxed: 1, list: value.list, n: null, s: 'x"y' }));
    expect(stableStringify({ toJSON: (k: string) => `key:${k}` })).to.equal('"key:"');
    expect(stableStringify(undefined)).to.equal('null');
    expect(stableStringify('a')).to.equal('"a"');
  });

  it('stableStringify sorts by code unit and throws on cycles and bigints', () => {
    expect(stableStringify({ '｡': 1, '\u{1F600}': 2 })).to.equal('{"\u{1F600}":2,"｡":1}');
    const shared = { x: 1 };
    expect(stableStringify([shared, shared])).to.equal('[{"x":1},{"x":1}]');
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => stableStringify(cyclic)).to.throw(TypeError);
    expect(() => stableStringify({ n: 1n })).to.throw(TypeError);
  });
});

describe('jsonValue', () => {
  it('gives the value as a JSON round trip gives it back', () => {
    const value = {
      at: new Date(5),
      u: undefined,
      f: () => 1,
      custom: { toJSON: () => ({ kind: 'custom' }) },
      grid: [[1, undefined], [() => 1, { n: null }]],
      s: 'x',
    };
    expect(jsonValue(value)).to.deep.equal({ at: '1970-01-01T00:00:00.005Z', custom: { kind: 'custom' }, grid: [[1, null], [null, { n: null }]], s: 'x' });
    expect(jsonValue('a')).to.equal('a');
    expect(jsonValue(null)).to.equal(null);
    expect(jsonValue(new Date(0))).to.equal('1970-01-01T00:00:00.000Z');
  });

  it('returns a copy that shares nothing with the input', () => {
    const value = { a: { b: [1] } };
    const out = jsonValue<typeof value>(value);
    expect(out.a).to.not.equal(value.a);
    expect(out.a.b).to.not.equal(value.a.b);
  });

  it('accepts a value reached twice that is not a cycle', () => {
    const shared = { x: 1 };
    expect(jsonValue({ a: shared, b: [shared] })).to.deep.equal({ a: { x: 1 }, b: [{ x: 1 }] });
  });

  it('throws on a non-finite number, naming its path', () => {
    expect(() => jsonValue({ mail: { retries: NaN } })).to.throw(TypeError, 'jsonValue: NaN at mail.retries is not a JSON number');
    expect(() => jsonValue({ list: [1, [2, Infinity]] })).to.throw(TypeError, 'jsonValue: Infinity at list.1.1 is not a JSON number');
    expect(() => jsonValue({ n: new Number(-Infinity) })).to.throw(TypeError, 'jsonValue: -Infinity at n is not a JSON number');
    expect(() => jsonValue({ custom: { toJSON: () => ({ n: NaN }) } })).to.throw(TypeError, 'jsonValue: NaN at custom.n is not a JSON number');
    expect(() => jsonValue(NaN)).to.throw(TypeError, 'jsonValue: the value, NaN, is not a JSON number');
  });

  it('throws on a bigint, naming its path', () => {
    expect(() => jsonValue({ limits: { max: 1n } })).to.throw(TypeError, 'jsonValue: a bigint at limits.max has no JSON form');
    expect(() => jsonValue(1n)).to.throw(TypeError, 'jsonValue: the value, a bigint, has no JSON form');
  });

  it('throws on a cycle, naming where it closes', () => {
    const cyclic: Record<string, unknown> = { a: { list: [] as unknown[] } };
    (cyclic.a as { list: unknown[] }).list.push(cyclic);
    expect(() => jsonValue(cyclic)).to.throw(TypeError, 'jsonValue: the value holds a cycle at a.list.0');
  });

  it('throws on a top-level value with no JSON form', () => {
    expect(() => jsonValue(undefined)).to.throw(TypeError, 'jsonValue: the value has no JSON form (undefined)');
    expect(() => jsonValue(() => 1)).to.throw(TypeError, 'jsonValue: the value has no JSON form (function)');
    expect(() => jsonValue(Symbol('s'))).to.throw(TypeError, 'jsonValue: the value has no JSON form (symbol)');
    expect(() => jsonValue({ toJSON: () => undefined })).to.throw(TypeError, 'jsonValue: the value has no JSON form (undefined)');
  });

  it('wraps another JSON.stringify failure, keeping it as the cause', () => {
    const failure = new Error('boom');
    let thrown: unknown;
    try {
      jsonValue({ a: { toJSON: () => { throw failure; } } });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).to.be.instanceOf(TypeError);
    expect((thrown as Error).message).to.equal('jsonValue: the value cannot be written as JSON: boom');
    expect((thrown as Error).cause).to.equal(failure);
  });
});
