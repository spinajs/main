import { expect } from 'chai';
import 'mocha';
import { CacheCodec, CacheValueNotSerializable } from '../src/index.js';

class Money {
  constructor(public readonly cents: number) {}
}

describe('CacheCodec', () => {
  const codec = new CacheCodec();

  it('round-trips raw rows exactly: Date, Buffer, BigInt, Map, Set, undefined', () => {
    const row = { at: new Date(0), blob: Buffer.from('ab'), big: 10n, tags: new Set(['x']), map: new Map([['k', 1]]), none: undefined, list: [1, 'a', null] };
    const back = codec.decode<typeof row>(codec.encode(row));
    expect(back).to.deep.eq(row);
    expect(Buffer.isBuffer(back.blob)).to.eq(true);
    expect(back).to.not.eq(row);
  });

  it('refuses a value it would not give back as it was, naming where', () => {
    expect(() => codec.encode({ fn: () => 1 })).to.throw(CacheValueNotSerializable, '$.fn');
    expect(() => codec.encode({ price: new Money(5) })).to.throw(CacheValueNotSerializable, 'Money');
    expect(() => codec.encode([Symbol('s')])).to.throw(CacheValueNotSerializable, '$.0');
    expect(() => codec.encode(new Map([['k', new Money(1)]]))).to.throw(CacheValueNotSerializable);
  });

  it('refuses a value node:v8 cannot write, such as an ArrayBuffer whose bytes were handed over', () => {
    const buffer = new ArrayBuffer(8);
    structuredClone(buffer, { transfer: [buffer] });
    expect(() => codec.encode({ buffer })).to.throw(CacheValueNotSerializable, 'cannot be serialized');
  });

  it('throws on bytes that are not a stored value', () => {
    expect(() => codec.decode(new Uint8Array([1, 2, 3]))).to.throw();
  });
});
