import 'mocha';
import { expect } from 'chai';
import { runInNewContext } from 'node:vm';
import { InvalidArgument } from '@spinajs/exceptions';
import { stableEncode } from '../src/index.js';
import { sha256 } from '../src/crypto/index.js';

describe('stableEncode', () => {
  const same = (a: unknown, b: unknown) => expect(stableEncode(a)).to.eq(stableEncode(b));

  it('gives one text whatever the order of object keys, map entries and set items', () => {
    same({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 });
    same(new Map<unknown, unknown>([['a', 1], [2, 'b']]), new Map<unknown, unknown>([[2, 'b'], ['a', 1]]));
    same(new Set(['a', 1]), new Set([1, 'a']));
    same({ __proto__: null, a: 1 }, { a: 1 });
  });

  it('takes a missing property and an undefined one, a hole and undefined, -0 and 0 as equal', () => {
    same({ a: undefined, b: 1 }, { b: 1 });
    const holed: unknown[] = [1];
    holed[2] = 2;
    same(holed, [1, undefined, 2]);
    same(-0, 0);
    same(Buffer.from([1, 2]), new Uint8Array([1, 2]));
  });

  it('gives different texts to values of different types or structure', () => {
    const values: unknown[] = [
      1, 1n, '1', new Date(1), true, 'true', 't', null, undefined, 'l', 'u', NaN, 'NaN', Infinity, -Infinity, new Date(NaN),
      [], [[]], [undefined], [''], '', {}, { a: null }, ['a', 'b'], ['ab'], ['a,b'], ['a","b'], [['a'], 'b'], ['a', ['b']],
      { 'a":"b': 1 }, { a: 'b' }, { 0: 'a' }, ['a'], new Set(['a']), new Map([['a', 1]]), [['a', 1]], { a: 1 },
      Buffer.from([1]), new Int8Array([1]), [1], '\uD800', '\uDC00',
    ];
    expect(new Set(values.map(stableEncode)).size).to.eq(values.length);
  });

  it('refuses a value without an equality of its own, and names its path', () => {
    class Id {
      public constructor(public readonly value: string) {}
    }
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const shared = { a: 1 };
    expect(() => stableEncode([() => 1])).to.throw(InvalidArgument, '$[0] is a function');
    expect(() => stableEncode(Symbol('s'))).to.throw(InvalidArgument, '$ is a symbol');
    expect(() => stableEncode([{ id: new Id('5') }])).to.throw(InvalidArgument, '$[0].id is an instance of Id');
    expect(() => stableEncode(new Map([['k', new Id('5')]]))).to.throw(InvalidArgument, '$<value> is an instance of Id');
    expect(() => stableEncode(cyclic)).to.throw(InvalidArgument, '$.self is a cycle');
    expect(() => stableEncode(runInNewContext('({ a: 1 })'))).to.throw(InvalidArgument, 'made in another realm or by Object.create');
    same([shared, shared], [{ a: 1 }, { a: 1 }]);
  });

  it('keeps its text (format lock: callers store it and its hash)', () => {
    const value = ['users', 1, 1n, { b: [null, undefined], a: 'ą' }, new Map([[1, true]]), new Set(['x']), new Date(0), Buffer.from([1])];
    expect(stableEncode(value)).to.eq('["users",n1,i1,{"a":"ą","b":[l,u]},M[n1:t],S["x"],D0,xUint8Array(01)]');
    // the digest hashKey() of @spinajs/cache gives for the same parts
    expect(sha256(stableEncode(value), 'base64url')).to.eq('dOJNvvqAEhFoAgHEylzwfndy97jQEZtk7CRuX5zYygw');
  });
});
