import { expect } from 'chai';
import 'mocha';
import { Injectable, NewInstance } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CacheStore, MemoryCacheStore, cache } from '../src/index.js';

@NewInstance()
@Injectable(CacheStore)
class VersionlessStore extends MemoryCacheStore {
  public override versions(): Promise<readonly string[]> {
    return Promise.reject(new Error('store down'));
  }
}

const CONFIG = { cache: { ttlJitter: 0, caches: { default: {}, down: { store: VersionlessStore.name } } } };

describe('Cache.versions', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp({ config: CONFIG });
  });

  afterEach(async () => {
    await app.dispose();
  });

  it('reads the same versions until a tag is bumped, in the order asked', async () => {
    const first = await cache().versions(['a', 'b']);
    const again = await cache().versions(['a', 'b']);
    await cache().invalidate(['b']);
    const after = await cache().versions(['a', 'b']);

    expect(first).to.have.length(2);
    expect(again).to.deep.eq(first);
    expect(after?.[0]).to.eq(first?.[0]);
    expect(after?.[1]).to.not.eq(first?.[1]);
  });

  it('answers no versions for no tags', async () => {
    expect(await cache().versions([])).to.deep.eq([]);
  });

  it('answers undefined when the store fails: a failure is a miss', async () => {
    expect(await cache('down').versions(['a'])).to.eq(undefined);
  });
});
