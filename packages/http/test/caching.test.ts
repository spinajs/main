import 'mocha';
import { expect } from 'chai';
import { InvalidArgument } from '@spinajs/exceptions';
import { CacheControl, etagMatches, headerFields, mergeVary } from '../src/index.js';

describe('caching helpers', () => {
  it('merges Vary values once each, keeping the first spelling', () => {
    expect(mergeVary('Origin', ['accept', 'ORIGIN'], undefined, 'Accept, X-Late')).to.deep.eq(['Origin', 'accept', 'X-Late']);
    expect(mergeVary(' , Origin ,', [])).to.deep.eq(['Origin']);
  });

  it('splits a header that lists names, sent once or more than once', () => {
    expect(headerFields(' max-age=60, No-Store ,')).to.deep.eq(['max-age=60', 'No-Store']);
    expect(headerFields(['a, b', 'c'])).to.deep.eq(['a', 'b', 'c']);
    expect(headerFields(undefined)).to.deep.eq([]);
  });

  it('lets * stand for every field', () => {
    expect(mergeVary('Origin', ['*'])).to.deep.eq(['*']);
    expect(mergeVary('*', ['Cookie'])).to.deep.eq(['*']);
  });

  it('matches If-None-Match by the weak comparison', () => {
    expect(etagMatches('"a"', '"a"')).to.eq(true);
    expect(etagMatches('W/"a"', '"a"')).to.eq(true);
    expect(etagMatches('"a"', 'W/"a"')).to.eq(true);
    expect(etagMatches('"b", W/"a"', '"a"')).to.eq(true);
    expect(etagMatches(['"b"', '"a"'], '"a"')).to.eq(true);
    expect(etagMatches('*', '"a"')).to.eq(true);
    expect(etagMatches('"b"', '"a"')).to.eq(false);
    expect(etagMatches(undefined, '"a"')).to.eq(false);
    expect(etagMatches('W/"a"', 'W/"a"')).to.eq(true);
    expect(etagMatches(' \t"a"\t', '"a"')).to.eq(true);
    expect(etagMatches('', '"a"')).to.eq(false);
    expect(etagMatches('a', '"a"')).to.eq(false);
  });

  it('splits a quoted tag at its comma, so such a tag never matches', () => {
    expect(etagMatches('"v1,2"', '"v1,2"')).to.eq(false);
    expect(etagMatches('W/"v1,2", "b"', '"b"')).to.eq(true);
  });

  it('refuses a vary that names no header, or * next to a name', () => {
    for (const vary of [['Accept Language'], [''], 'Cookie', [1]]) {
      expect(() => {
        Reflect.construct(CacheControl, [60, { vary }]);
      }, JSON.stringify(vary)).to.throw(InvalidArgument, `CacheControl vary must be a list of request header names, got ${JSON.stringify(vary)}`);
    }
    expect(() => new CacheControl(60, { vary: ['*', 'Cookie'] })).to.throw(InvalidArgument, "CacheControl vary takes '*' alone");
    expect(() => new CacheControl(60, { vary: [] })).to.not.throw();
    expect(() => new CacheControl(60, { vary: ['*'] })).to.not.throw();
  });
});
