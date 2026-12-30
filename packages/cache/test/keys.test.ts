import { expect } from 'chai';
import 'mocha';
import { Container } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { CacheKeys, CacheScope, anyTag, bulkTag, partTag, rowTag } from '../src/index.js';

const keys = new CacheKeys();

/** The store key of `key` in `cache` while one registered scope, named S, answers `segments`. */
async function scoped(cache: string, key: string, segments: readonly string[]): Promise<string | null> {
  class S extends CacheScope {
    public segments(): readonly string[] {
      return segments;
    }
  }
  const container = new Container();
  container.register(S).as(CacheScope);
  return container.resolve(CacheKeys).storeKey(cache, key);
}

describe('keys and tags', () => {
  it('builds a store key that no cache name or segment can forge', async () => {
    expect(await new Container().resolve(CacheKeys).storeKey('default', 'k')).to.eq('default//k');
    expect(await new Container().resolve(CacheKeys).storeKey('a/S/1/b', 'k')).to.eq('a%2FS%2F1%2Fb//k');
    expect(await scoped('a', 'k', ['t/1', 'x'])).to.eq('a/S/2/t%2F1/x//k');
    expect(await scoped('a', 'k', ['b/c'])).to.eq('a/S/1/b%2Fc//k');
    expect(await scoped('a', 'k', ['', 'x'])).to.eq('a/S/2/%/x//k');
  });

  it('hashes key parts to a stable short key', () => {
    const parts = ['default', 'select * from t where id = ?', [1, new Date(0)]];
    expect(keys.hash(parts)).to.eq(keys.hash(['default', 'select * from t where id = ?', [1, new Date(0)]]));
    expect(keys.hash(parts)).to.not.eq(keys.hash(['default', 'select * from t where id = ?', [2, new Date(0)]]));
    expect(keys.hash(parts)).to.match(/^[A-Za-z0-9_-]{43}$/);
    expect(() => keys.hash([() => 1])).to.throw(InvalidArgument);
  });

  it('writes the four tag kinds of a table from the texts it is given', () => {
    expect(rowTag('invoice', '17')).to.eq('row:invoice:17');
    expect(rowTag('tag_pair', '["1","a"]')).to.eq('row:tag_pair:["1","a"]');
    expect(partTag('invoice', 'customer_id', '5')).to.eq('part:invoice:customer_id=5');
    expect(anyTag('invoice')).to.eq('any:invoice');
    expect(bulkTag('invoice')).to.eq('bulk:invoice');
  });
});
