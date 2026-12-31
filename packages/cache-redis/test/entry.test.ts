import { expect } from 'chai';
import 'mocha';
import type { CacheEntry } from '@spinajs/cache';
import { decodeEntry, encodeEntry } from '../src/entry.js';

describe('the text of a stored entry', () => {
  it('gives back tags, versions, times and every byte value exactly', () => {
    const entry: CacheEntry = {
      value: Uint8Array.from({ length: 256 }, (_, i) => i),
      tags: ['row:t:["1","a"]', 'part:t:c=a,b', 'x|y', 'line\nbreak', 'zażółć', ''],
      versions: ['0', '17', '3', '0', '9', '1'],
      storedAt: 1_700_000_000_123,
      ttlMs: 4000,
      swrMs: 500,
    };
    const back = decodeEntry(encodeEntry(entry));
    expect({ ...back, value: [...(back?.value ?? [])] }).to.deep.eq({ ...entry, value: [...entry.value] });
  });

  it('gives back an entry without tags', () => {
    const entry: CacheEntry = { value: Buffer.from([1, 2]), tags: [], versions: [], storedAt: 1, ttlMs: 2, swrMs: 0 };
    expect(decodeEntry(encodeEntry(entry))).to.deep.eq(entry);
  });

  it('puts tags and versions on the first two lines, every item after a comma', () => {
    const text = encodeEntry({ value: new Uint8Array([1]), tags: ['a,b', ''], versions: ['1', '0'], storedAt: 1, ttlMs: 2, swrMs: 0 });
    expect(text.split('\n')).to.deep.eq([',a%2Cb,', ',1,0', '1,2,0', 'AQ==']);
  });

  it('answers undefined for text it did not write', () => {
    expect(decodeEntry('garbage')).to.eq(undefined);
    expect(decodeEntry(',a\n,1\nx,1,0\nAQ==')).to.eq(undefined);
    expect(decodeEntry(',%E0%A4%A\n,1\n1,1,0\nAQ==')).to.eq(undefined);
  });
});
