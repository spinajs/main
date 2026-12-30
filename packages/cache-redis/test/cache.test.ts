import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { cache } from '@spinajs/cache';
import { AsyncService, Injectable, Singleton } from '@spinajs/di';
import { FakeRedis } from '@spinajs/redis/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { RedisCacheConnection } from '../src/index.js';
import { versionKey } from '../src/keys.js';
import { mockApp, openStore } from './support.js';

@Singleton()
@Injectable()
class InvalidatesAtTheEnd extends AsyncService {
  public override async dispose(): Promise<void> {
    await cache('shared').invalidate(['any:t']);
    await super.dispose();
  }
}

describe('RedisCacheStore in a cache', () => {
  let app: TestApp;

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  it('is the store a cache names: one computation, hits afterwards, a miss after an invalidation', async () => {
    app = await mockApp({ caches: { shared: { store: 'RedisCacheStore' } } });
    let runs = 0;
    const compute = async (): Promise<{ at: Date; n: number }> => ({ at: new Date(0), n: (runs += 1) });
    expect(await cache('shared').wrap('k', { ttl: '1m', tags: ['any:t'] }, compute)).to.deep.eq({ at: new Date(0), n: 1 });
    expect(await cache('shared').wrap('k', { ttl: '1m', tags: ['any:t'] }, compute)).to.deep.eq({ at: new Date(0), n: 1 });
    await cache('shared').invalidate(['any:t']);
    expect(await cache('shared').get('k')).to.eq(undefined);
    expect(runs).to.eq(1);
  });

  // Processes of two versions share these keys during a deployment.
  it('stores an entry and the versions of its tags under fixed key names', async () => {
    app = await mockApp({ caches: { shared: { store: 'RedisCacheStore' } } });
    await cache('shared').set('user:1', 7, { ttl: '1m', tags: ['any:user', 'a,b'] });
    const { client } = await app.resolve(RedisCacheConnection);
    expect((await client.keys('*')).sort()).to.deep.eq(['cache:e:shared//user:1', 'cache:v:a%2Cb', 'cache:v:any%3Auser']);
  });

  it("strict: a tiered cache over Redis sees another process's bump at once", async () => {
    app = await mockApp({ caches: { shared: { store: 'TieredCacheStore', lower: 'RedisCacheStore', consistency: 'strict' } } });
    await cache('shared').set('k', 7, { ttl: '1m', tags: ['any:t'] });
    expect(await cache('shared').get('k')).to.eq(7);
    const elsewhere = await openStore(app);
    await elsewhere.bump(['any:t']);
    expect(await cache('shared').get('k')).to.eq(undefined);
  });

  it('reads a Redis that fails as a miss and returns the computed value', async () => {
    app = await mockApp({ caches: { shared: { store: 'RedisCacheStore' } } });
    const connection = await app.resolve(RedisCacheConnection);
    sinon.stub(connection.client, 'evalsha').rejects(new Error('connection lost'));
    expect(await cache('shared').wrap('k', { ttl: '1m' }, async () => 'fresh')).to.eq('fresh');
    expect(await cache('shared').get('k')).to.eq(undefined);
  });

  it('reads a Redis that takes the connection and never answers as a miss after commandTimeout, and wrap after two', async () => {
    const fake = new FakeRedis();
    await fake.open();
    try {
      fake.rule = (name) => (name === 'evalsha' ? '' : undefined);
      app = await createTestApp({ config: { cache: { redis: { host: '127.0.0.1', port: fake.port, commandTimeout: 200 }, caches: { shared: { store: 'RedisCacheStore' } } } } });
      const timed = async (call: () => Promise<unknown>): Promise<[unknown, number]> => {
        const start = performance.now();
        return [await call(), performance.now() - start];
      };
      const [read, readMs] = await timed(() => cache('shared').get('k'));
      const [wrapped, wrapMs] = await timed(() => cache('shared').wrap('k', { ttl: '1m', tags: ['any:t'] }, async () => 'fresh'));
      expect([read, wrapped]).to.deep.eq([undefined, 'fresh']);
      expect(readMs).to.be.within(190, 1000);
      expect(wrapMs).to.be.within(390, 1500);
    } finally {
      await fake.close();
    }
  });

  // Fails when an invalidation reaches only the caches this process has read or written.
  it('a process that never read through the cache still invalidates it in Redis', async () => {
    app = await mockApp({ caches: { shared: { store: 'RedisCacheStore' } } });
    const elsewhere = await openStore(app);
    await elsewhere.set('k', { value: new Uint8Array([1]), tags: ['any:t'], versions: await elsewhere.versions(['any:t']), storedAt: Date.now(), ttlMs: 60_000, swrMs: 0 });
    await cache('shared').invalidate(['any:t']);
    expect((await elsewhere.get('k'))?.valid).to.not.eq(true);
  });

  // Fails without the replay of refused bumps (the entry from before the refused bump is read as valid once Redis
  // answers) and when the kept bump is never sent (the tag's version does not move).
  it('sends a bump Redis refused before its next read, so the entry from before it is not served', async () => {
    app = await mockApp({ caches: { shared: { store: 'RedisCacheStore' } } });
    const connection = await app.resolve(RedisCacheConnection);
    const tagKey = versionKey(connection.keyPrefix, 'any:t');
    await cache('shared').set('k', 7, { ttl: '1m', tags: ['any:t'] });
    const before = await connection.client.get(tagKey);
    const refuse = sinon.stub(connection.client, 'evalsha').rejects(new Error('connection lost'));
    await cache('shared').invalidate(['any:t']);
    refuse.restore();
    expect(await cache('shared').get('k')).to.eq(undefined);
    expect(await connection.client.get(tagKey)).to.not.eq(before);
  });

  it('a service resolved after the connection can still invalidate in its dispose()', async () => {
    app = await mockApp({ caches: { shared: { store: 'RedisCacheStore' } } });
    const { client, keyPrefix } = await app.resolve(RedisCacheConnection);
    const tagKey = versionKey(keyPrefix, 'any:t');
    await cache('shared').set('k', 7, { ttl: '1m', tags: ['any:t'] });
    const before = await client.get(tagKey);
    const other = client.duplicate();
    await app.resolve(InvalidatesAtTheEnd);
    await app.dispose();
    expect(await other.get(tagKey)).to.be.a('string').and.not.eq(before);
    other.disconnect();
  });
});
