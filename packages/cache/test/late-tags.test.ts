import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { Injectable, NewInstance } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CacheService, CacheStore, MemoryCacheStore, cache } from '../src/index.js';
import type { CacheEntry, CacheMiss } from '../src/index.js';

/** Hears a bump of 'owner' after the versions of an entry were read and before it is written. */
@NewInstance()
@Injectable(CacheStore)
class BumpedBeforeWriteStore extends MemoryCacheStore {
  public override async set(key: string, entry: CacheEntry): Promise<void> {
    await this.bump(['owner']);
    return super.set(key, entry);
  }
}

const CONFIG = {
  cache: { ttlJitter: 0, maxTtl: '10m', caches: { default: {}, other: {}, bumped: { store: BumpedBeforeWriteStore.name }, tiered: { store: 'TieredCacheStore', lower: 'MemoryCacheStore' } } },
};
const OPTIONS = { ttl: '1m', tags: ['all'] };

async function missOf(name = 'default'): Promise<CacheMiss<string>> {
  const found = await cache(name).lookup<string>('k', OPTIONS);
  if (found.hit) throw new Error('expected a miss');
  return found;
}

describe('fill() with tags only the value tells', () => {
  let app: TestApp;
  let clock: sinon.SinonFakeTimers;

  beforeEach(async () => {
    app = await createTestApp({ config: CONFIG });
    clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
  });

  afterEach(async () => {
    clock.restore();
    await app.dispose();
  });

  for (const tag of ['all', 'owner']) {
    it(`stores the value, until '${tag}' is invalidated`, async () => {
      await (await missOf()).fill('v', ['owner']);
      expect(await cache().get('k')).to.eq('v');
      await cache().invalidate([tag]);
      expect(await cache().get('k')).to.eq(undefined);
    });
  }

  for (const tag of ['all', 'owner', 'of something else']) {
    it(`stores nothing when '${tag}' was invalidated since the lookup`, async () => {
      const miss = await missOf();
      await cache('other').invalidate([tag]);
      await miss.fill('old', ['owner']);
      expect(await cache().get('k')).to.eq(undefined);
    });
  }

  it('stores nothing when messages of the bus may have been lost since the lookup', async () => {
    const miss = await missOf();
    await (await app.container.resolve(CacheService)).clearLocal();
    await miss.fill('old', ['owner']);
    expect(await cache().get('k')).to.eq(undefined);
  });

  it('stores an invalid entry when a late tag is invalidated while it is written', async () => {
    await (await missOf('bumped')).fill('old', ['owner']);
    expect(await cache('bumped').get('k')).to.eq(undefined);
  });

  it('stores nothing under late tags in a tiered store, which cannot know every bump, and stores without them', async () => {
    const miss = await missOf('tiered');
    await miss.fill('v', ['owner']);
    expect(await cache('tiered').get('k')).to.eq(undefined);
    await miss.fill('v');
    expect(await cache('tiered').get('k')).to.eq('v');
  });

  it('replaces a stale value under late tags', async () => {
    await cache().set('k', 'old', { ...OPTIONS, swr: '1m' });
    clock.tick(61_000);
    const stale = await cache().lookup<string>('k', OPTIONS);
    if (!stale.hit) throw new Error('expected a stale hit');
    await stale.fill?.('new', ['owner']);
    expect(await cache().get('k')).to.eq('new');
    await cache().invalidate(['owner']);
    expect(await cache().get('k')).to.eq(undefined);
  });

  it('counts cache.maxTtl from the lookup, not from the reading of the late tags', async () => {
    const miss = await missOf();
    clock.tick(9.5 * 60_000);
    await miss.fill('v', ['owner']);
    clock.tick(29_999);
    expect(await cache().get('k')).to.eq('v');
    clock.tick(1);
    expect(await cache().get('k')).to.eq(undefined);
  });
});
