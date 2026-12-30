import { expect } from 'chai';
import 'mocha';
import { runInNewContext } from 'node:vm';
import { InvalidArgument } from '@spinajs/exceptions';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CacheKeys, cache } from '../src/index.js';

const WIDE = 'ā';

// Each gives a string equal to its input that V8 holds two-byte, while a literal of the same text is one-byte.
const REBUILT: Record<string, (s: string) => string> = {
  slice: (s) => (WIDE + s).slice(1),
  split: (s) => `${WIDE}|${s}`.split('|')[1],
  replace: (s) => (WIDE + s).replace(WIDE, ''),
  buffer: (s) => Buffer.from(WIDE + s).toString('utf8').slice(1),
  json: (s) => String(JSON.parse(JSON.stringify(WIDE + s))).slice(1),
  concat: (s) => (WIDE + s.slice(0, 4)).slice(1) + s.slice(4),
};

const TEXTS = {
  ascii: 'SELECT * FROM users WHERE id = ?',
  polish: 'zażółć gęślą jaźń, padded past thirteen',
  astral: 'SELECT \u{1F600} FROM \u{1D518} WHERE id = ?',
};

const keys = new CacheKeys();
const differ = (a: unknown[], b: unknown[]): boolean => keys.hash(a) !== keys.hash(b);

describe('CacheKeys.hash', () => {
  it('hashes a string by its value, however the string was built', () => {
    for (const [text, value] of Object.entries(TEXTS)) {
      for (const [how, rebuild] of Object.entries(REBUILT)) {
        const other = rebuild(value);
        expect(other, `${text} ${how}`).to.eq(value);
        expect(keys.hash([other]), `${text} ${how}`).to.eq(keys.hash([value]));
        expect(keys.hash([{ [other]: [other] }]), `${text} ${how} nested`).to.eq(keys.hash([{ [value]: [value] }]));
      }
    }
    const fragment = 'Zażółć gęślą jaźń|SELECT * FROM users WHERE id = ?'.split('|')[1];
    expect(keys.hash([fragment])).to.eq(keys.hash([TEXTS.ascii]));
  });

  it('ignores the insertion order of object keys, map entries and set items', () => {
    expect(keys.hash([{ a: 1, b: { c: 2, d: 3 } }])).to.eq(keys.hash([{ b: { d: 3, c: 2 }, a: 1 }]));
    expect(keys.hash([new Map<unknown, unknown>([['a', 1], [2, 'b']])])).to.eq(keys.hash([new Map<unknown, unknown>([[2, 'b'], ['a', 1]])]));
    expect(keys.hash([new Set(['a', 1])])).to.eq(keys.hash([new Set([1, 'a'])]));
    expect(keys.hash([{ __proto__: null, a: 1 }])).to.eq(keys.hash([{ a: 1 }]));
  });

  it('keys a number by its value and apart from a bigint or a string', () => {
    expect(keys.hash([0])).to.eq(keys.hash([-0]));
    expect(keys.hash([NaN])).to.eq(keys.hash([Number('x')]));
    expect(keys.hash([1])).to.eq(keys.hash([1.0]));
    expect(differ([1], [1n])).to.eq(true);
    expect(differ([1], ['1'])).to.eq(true);
    expect(differ([1n], ['1'])).to.eq(true);
    expect(differ([NaN], ['NaN'])).to.eq(true);
    expect(differ([Infinity], [-Infinity])).to.eq(true);
    expect(differ([true], ['true'])).to.eq(true);
    expect(differ([new Date(0)], [0])).to.eq(true);
  });

  it('keeps apart parts an application holds different', () => {
    expect(differ(['a', 'b'], ['ab'])).to.eq(true);
    expect(differ(['a,b'], ['a', 'b'])).to.eq(true);
    expect(differ(['a","b'], ['a', 'b'])).to.eq(true);
    expect(differ([{ 'a":"b': 1 }], [{ a: 'b' }])).to.eq(true);
    expect(differ([['a'], 'b'], ['a', ['b']])).to.eq(true);
    expect(differ([[]], [])).to.eq(true);
    expect(differ([''], [])).to.eq(true);
    expect(differ(['\uD800'], ['\uDC00'])).to.eq(true);
    expect(differ([{ 0: 'a' }], [['a']])).to.eq(true);
    expect(differ([new Map([['a', 1]])], [[['a', 1]]])).to.eq(true);
    expect(differ([new Set(['a'])], [['a']])).to.eq(true);
    expect(differ([Buffer.from([1])], [[1]])).to.eq(true);
    expect(differ([new Uint8Array([1])], [new Int8Array([1])])).to.eq(true);
    expect(keys.hash([Buffer.from([1, 2])])).to.eq(keys.hash([new Uint8Array([1, 2])]));
  });

  it('holds undefined apart from null, and an undefined property the same as a missing one', () => {
    expect(differ([undefined], [null])).to.eq(true);
    expect(differ([undefined], [])).to.eq(true);
    expect(differ([{ a: null }], [{}])).to.eq(true);
    expect(keys.hash([{ a: undefined, b: 1 }])).to.eq(keys.hash([{ b: 1 }]));
    const holed: unknown[] = [1];
    holed[2] = 2;
    expect(keys.hash([holed])).to.eq(keys.hash([[1, undefined, 2]]));
  });

  it('keys a date by its time and refuses what has no value equality', () => {
    expect(keys.hash([new Date(5)])).to.eq(keys.hash([new Date(5)]));
    expect(differ([new Date(5)], [new Date(6)])).to.eq(true);
    class Id {
      public constructor(public readonly value: string) {}
    }
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    const shared = { a: 1 };
    expect(() => keys.hash([() => 1])).to.throw(InvalidArgument, 'a function');
    expect(() => keys.hash([Symbol('s')])).to.throw(InvalidArgument, 'a symbol');
    expect(() => keys.hash([{ id: new Id('5') }])).to.throw(InvalidArgument, '$[0].id is an instance of Id');
    expect(() => keys.hash([cyclic])).to.throw(InvalidArgument, '$[0].self is a cycle');
    expect(keys.hash([shared, shared])).to.eq(keys.hash([{ a: 1 }, { a: 1 }]));
  });

  it('says what to pass instead of a class instance or a cycle', () => {
    class DateTime {
      public toISO(): string {
        return '1970-01-01T00:00:00.000Z';
      }
    }
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    expect(() => keys.hash([new DateTime()])).to.throw(InvalidArgument, "is an instance of DateTime, which has no key encoding; pass a plain value instead");
    expect(() => keys.hash([new DateTime()])).to.throw(InvalidArgument, "such as a luxon DateTime's toISO() or toMillis(), or a model's primary key");
    expect(() => keys.hash([cyclic])).to.throw(InvalidArgument, '$[0][0] is a cycle, which has no key encoding; pass a plain value instead');
  });

  it('names an object of another realm or from Object.create as such, not as an instance of Object', () => {
    const foreign = 'is an object whose prototype is not Object.prototype (made in another realm or by Object.create)';
    expect(() => keys.hash([runInNewContext('({ a: 1 })')])).to.throw(InvalidArgument, foreign);
    expect(() => keys.hash([runInNewContext('new Date(0)')])).to.throw(InvalidArgument, foreign);
    expect(() => keys.hash([Object.create({ a: 1 })])).to.throw(InvalidArgument, foreign);
  });

  it('keeps its encoding (format lock: a change needs a changeset)', () => {
    // A change of this value is a change of every stored key.
    expect(keys.hash(['users', 1, 1n, { b: [null, undefined], a: 'ą' }, new Map([[1, true]]), new Set(['x']), new Date(0), Buffer.from([1])])).to.eq('dOJNvvqAEhFoAgHEylzwfndy97jQEZtk7CRuX5zYygw');
  });
});

describe('CacheKeys.hash through cache()', () => {
  const OPTIONS = { ttl: '1m' };
  const query = TEXTS.ascii;
  const rebuilt = REBUILT.slice(query);
  let app: TestApp;
  let runs: number;
  const compute = async (): Promise<number> => {
    runs += 1;
    return runs;
  };

  beforeEach(async () => {
    app = await createTestApp({ config: { cache: { ttlJitter: 0, maxTtl: '10m', caches: { default: {} } } } });
    runs = 0;
  });

  afterEach(async () => {
    await app.dispose();
  });

  it('finds an entry by a key built from an equal string another way', async () => {
    await cache().wrap(keys.hash(['users', query]), OPTIONS, compute);
    expect(await cache().wrap(keys.hash(['users', rebuilt]), OPTIONS, compute)).to.eq(1);
    expect(runs).to.eq(1);
  });

  it('deletes an entry by a key built from an equal string another way', async () => {
    await cache().wrap(keys.hash(['users', query]), OPTIONS, compute);
    await cache().delete(keys.hash(['users', rebuilt]));
    expect(await cache().wrap(keys.hash(['users', query]), OPTIONS, compute)).to.eq(2);
  });

  it('joins a running computation of a key built another way', async () => {
    const both = await Promise.all([cache().wrap(keys.hash(['users', query]), OPTIONS, compute), cache().wrap(keys.hash(['users', rebuilt]), OPTIONS, compute)]);
    expect(both).to.deep.eq([1, 1]);
    expect(runs).to.eq(1);
  });
});
