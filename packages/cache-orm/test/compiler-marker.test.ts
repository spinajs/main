import 'mocha';
import { expect } from 'chai';
import { readFileSync } from 'node:fs';

describe('compiler marker of .cache()', () => {
  it('marks .cache() of both merged select builders with @spinajs cache-query in the emitted declarations', () => {
    const declared = readFileSync(new URL('../lib/query.d.ts', import.meta.url), 'utf8');
    const marked = declared.match(/@spinajs cache-query\s*\*\/\s*cache\(options: CacheQueryOptions\)/g) ?? [];
    expect(marked).to.have.length(2);
  });
});
