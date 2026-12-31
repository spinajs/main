import { expect } from 'chai';
import 'mocha';
import { CacheStore, MemoryCacheStore, cache } from '@spinajs/cache';
import { Injectable, NewInstance } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { ResponseReads } from '../src/index.js';
import type { CollectedRead } from '../src/index.js';

/** Fails the versions read while `failing`: a store that lost its connection for one call. */
@NewInstance()
@Injectable(CacheStore)
class FlakyVersionsStore extends MemoryCacheStore {
  public static failing = false;

  public override versions(tags: readonly string[]): Promise<readonly string[]> {
    return FlakyVersionsStore.failing ? Promise.reject(new Error('store down')) : super.versions(tags);
  }
}

/** Never answers a versions read: a Redis client queueing its commands while it reconnects. */
@NewInstance()
@Injectable(CacheStore)
class HangingVersionsStore extends MemoryCacheStore {
  public override versions(): Promise<readonly string[]> {
    return new Promise(() => undefined);
  }
}

const read = (over: Partial<CollectedRead> = {}): CollectedRead => ({ tags: ['any:t'], untracked: [], opaque: false, principalScoped: false, uncommitted: false, ...over });

const readsOf = (explicitTags: readonly string[] = []): ResponseReads => new ResponseReads(cache(), 'response', explicitTags, 250);

describe('ResponseReads', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp({ config: { cache: { ttlJitter: 0, bus: 'InProcessTagBus', caches: { default: {}, flaky: { store: FlakyVersionsStore.name }, hanging: { store: HangingVersionsStore.name } } } } });
  });

  afterEach(async () => {
    await app.dispose();
  });

  it('keeps a value under every tag it saw, and a bump of any of them drops it', async () => {
    const reads = readsOf(['report']);
    await reads.record(read());

    expect(await reads.keep('k', { ttl: '1m' }, { n: 1 })).to.eq(undefined);
    expect(reads.tags()).to.deep.eq(['any:t', 'report']);
    expect(await cache().get('k')).to.deep.eq({ n: 1 });
    await cache().invalidate(['any:t']);
    expect(await cache().get('k')).to.eq(undefined);
  });

  it('refuses to keep a value when a tag moved after its version was read', async () => {
    const reads = readsOf();
    await reads.record(read());
    await cache().invalidate(['any:t']);

    expect(await reads.keep('k', { ttl: '1m' }, { n: 1 })).to.eq('moved');
    expect(await cache().get('k')).to.eq(undefined);
  });

  it('reads the version of a tag once, at the first select that names it', async () => {
    const reads = readsOf();
    await reads.record(read());
    await cache().invalidate(['any:t']);
    await reads.record(read());

    expect(await reads.keep('k', { ttl: '1m' }, { n: 1 })).to.eq('moved');
  });

  it('fills a stale entry again and leaves a fresh one alone', async () => {
    const first = readsOf();
    await first.record(read());
    await first.keep('s', { ttl: 1, swr: '1m' }, { n: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const refresh = readsOf();
    await refresh.record(read());
    expect(await refresh.keep('s', { ttl: 1, swr: '1m' }, { n: 2 })).to.eq(undefined);
    expect(await cache().lookup('s', { ttl: 1, swr: '1m', tags: ['any:t'] })).to.deep.include({ hit: true, value: { n: 2 } });

    await first.keep('f', { ttl: '1m' }, { n: 1 });
    await first.keep('f', { ttl: '1m' }, { n: 2 });
    expect(await cache().get('f')).to.deep.eq({ n: 1 });
  });

  it('deletes a fresh entry the value to keep contradicts, and leaves one it agrees with', async () => {
    const reads = readsOf();
    await reads.record(read());
    await reads.keep('d', { ttl: '1m' }, { n: 1 });
    await reads.keep('d', { ttl: '1m' }, { n: 2 }, (held) => held.n !== 2);
    await reads.keep('e', { ttl: '1m' }, { n: 1 });
    await reads.keep('e', { ttl: '1m' }, { n: 1 }, (held) => held.n !== 1);

    expect([await cache().get('d'), await cache().get('e')]).to.deep.eq([undefined, { n: 1 }]);
  });

  it('keeps nothing when the first reading of a tag failed: a missing version is a miss', async () => {
    const reads = new ResponseReads(cache('flaky'), 'response', [], 250);
    FlakyVersionsStore.failing = true;
    try {
      await reads.record(read());
    } finally {
      FlakyVersionsStore.failing = false;
    }

    expect(await reads.keep('k', { ttl: '1m' }, { n: 1 })).to.eq('moved');
    expect(await cache('flaky').get('k')).to.eq(undefined);
  });

  it('stops waiting for a versions read the store does not answer, and keeps nothing for the response', async function () {
    // far below mocha's own limit, so a record() that waits for the store fails here
    this.timeout(2000);
    const reads = new ResponseReads(cache('hanging'), 'response', [], 50);
    await reads.record(read());

    expect(reads.refusal()).to.eq('failed');
  });

  it("refuses what it cannot vouch for, and takes named tags as the author's word", async () => {
    const cases: Array<[ResponseReads, (reads: ResponseReads) => Promise<void> | void, string | undefined]> = [
      [readsOf(), () => undefined, 'empty'],
      [readsOf(), (r) => r.record(read({ opaque: true })), 'opaque'],
      [readsOf(['report']), (r) => r.record(read({ opaque: true })), undefined],
      [readsOf(), (r) => r.record(read({ untracked: ['note'] })), 'untracked'],
      [readsOf(['report']), (r) => r.record(read({ untracked: ['note'] })), undefined],
      [readsOf(), (r) => r.record(read({ principalScoped: true })), 'principal'],
      [readsOf(['report']), (r) => r.record(read({ principalScoped: true })), 'principal'],
      [readsOf(['report']), (r) => r.record(read({ uncommitted: true })), 'uncommitted'],
      [readsOf(), (r) => r.selectStarted(), 'unseen'],
      [readsOf(['report']), (r) => r.selectStarted(), undefined],
      [readsOf(['report']), (r) => r.fail(), 'failed'],
      [readsOf(['report']), (r) => r.replayed(), 'replayed'],
    ];

    for (const [index, [reads, act, expected]] of cases.entries()) {
      await act(reads);
      expect(reads.refusal(), `case ${index}`).to.eq(expected);
    }
  });
});
