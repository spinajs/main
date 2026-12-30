import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { CacheConfigError } from '@spinajs/cache';
import type { CacheEntry, TagBump } from '@spinajs/cache';
import type { TestApp } from '@spinajs/testing';
import { RedisCacheConnection } from '../src/index.js';
import type { RedisCacheStore } from '../src/index.js';
import { entryKey, versionKey } from '../src/keys.js';
import { mockApp, openStore } from './support.js';

const bump = (...tags: string[]): TagBump[] => tags.map((tag) => ({ tag, version: `stamp.${tag}` }));

// A DEL of a version key stands in for everything that makes Redis lose one: an eviction, the key's expiry, a flush.
describe('RedisCacheStore (ioredis-mock)', () => {
  let app: TestApp;
  let connection: RedisCacheConnection;
  let store: RedisCacheStore;
  let replica: RedisCacheStore;

  const entry = async (tags: string[], extra: Partial<CacheEntry> = {}): Promise<CacheEntry> => ({
    value: new Uint8Array([1, 2, 3]),
    tags,
    versions: await store.versions(tags),
    storedAt: Date.now(),
    ttlMs: 60_000,
    swrMs: 0,
    ...extra,
  });

  beforeEach(async () => {
    app = await mockApp();
    connection = await app.resolve(RedisCacheConnection);
    store = await openStore(app);
    replica = await openStore(app);
  });

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  // Fails for a store that answers a fixed version for a tag without a key ('0'), for a counter, and for a versions()
  // that mints a token on every call instead of keeping the first one.
  it('gives a tag without a version a new token that every process then reads, and at every bump a token never handed out', async () => {
    const [first] = await store.versions(['a']);
    expect(await replica.versions(['a'])).to.deep.eq([first]);
    const seen = new Set<string>([first]);
    for (let i = 0; i < 3; i += 1) {
      await (i % 2 === 0 ? store : replica).bump(bump('a', 'b'));
      const [a, b] = await store.versions(['a', 'b']);
      expect([seen.has(a), seen.has(b), a === b]).to.deep.eq([false, false, false]);
      seen.add(a);
      seen.add(b);
    }
    // Never empty, no '|' (the CacheStore contract), and nothing encodeURIComponent changes, so READ_ENTRY compares it as stored.
    for (const version of seen) expect(version).to.match(/^[0-9a-f-]+\.\d+\.\d+\.\d+$/);
  });

  // Fails for a versions() that reads and writes a missing key in two commands (GET, then SET): both callers miss the
  // key, both write, and they hold two tokens of which Redis keeps one.
  it('hands two processes that read a tag without a key at the same moment one token', async () => {
    const [[mine], [theirs]] = await Promise.all([store.versions(['n']), replica.versions(['n'])]);
    expect(theirs).to.eq(mine);
    expect(await connection.client.get(versionKey(connection.keyPrefix, 'n'))).to.eq(mine);
  });

  it('checks the versions inside the read, and drops an entry whose tag another process bumped', async () => {
    await store.set('k', await entry(['a', 'b']));
    await store.set('j', await entry(['c']));
    const versionReads = [sinon.spy(connection.client, 'get'), sinon.spy(connection.client, 'mget')];
    const read = await store.get('k');
    expect(read?.valid).to.eq(true);
    expect([...(read?.entry.value ?? [])]).to.deep.eq([1, 2, 3]);
    await replica.bump(bump('b'));
    expect((await store.get('k'))?.valid).to.eq(false);
    expect(await store.get('k')).to.eq(undefined);
    expect((await store.get('j'))?.valid).to.eq(true);
    expect(versionReads.map((spy) => spy.callCount)).to.deep.eq([0, 0]);
  });

  it('keeps a value computed before a bump invalid', async () => {
    const before = await entry(['a']);
    await replica.bump(bump('a'));
    await store.set('k', before);
    expect((await store.get('k'))?.valid).to.eq(false);
  });

  it('sends a script by its SHA, and its text only the first time', async () => {
    const byText = sinon.spy(connection.client, 'eval');
    const bySha = sinon.spy(connection.client, 'evalsha');
    await store.get('k');
    await store.get('k');
    expect([byText.callCount, bySha.callCount]).to.deep.eq([1, 2]);
  });

  // The version-key half fails for a versions() that does not renew a key it reads (every entry of a tag that is read
  // but never bumped would then turn into a miss maxTtl after the tag's first read).
  it('keeps an entry for ttl + swr capped by maxTtl, and a version for maxTtl after its last read or bump', async () => {
    const short = await openStore(app, 5000);
    await short.set('a', await entry([], { ttlMs: 1000, swrMs: 1000 }));
    await short.set('b', await entry([], { ttlMs: 4000, swrMs: 4000 }));
    await short.bump(bump('t'));
    await short.versions(['r']);
    await connection.client.pexpire(versionKey(connection.keyPrefix, 'r'), 1000);
    await short.versions(['r']);
    const pttl = (key: string): Promise<number> => connection.client.pttl(key);
    expect(await pttl(entryKey(connection.keyPrefix, 'a'))).to.be.within(1, 2000);
    expect(await pttl(entryKey(connection.keyPrefix, 'b'))).to.be.within(2001, 5000);
    expect(await pttl(versionKey(connection.keyPrefix, 't'))).to.be.within(4000, 5000);
    expect(await pttl(versionKey(connection.keyPrefix, 'r'))).to.be.within(4000, 5000);
  });

  // Fails for a store that reads a missing version key as a fixed version ('0'): the entry holds the version it read
  // before the bump, and once the bumped key is gone the old value would be served as valid.
  it('reads an entry as invalid when the version key of one of its tags is gone (evicted, expired, flushed)', async () => {
    await store.set('k', await entry(['a']));
    await replica.bump(bump('a')); // the write that invalidates it
    await connection.client.del(versionKey(connection.keyPrefix, 'a'));
    expect((await store.get('k'))?.valid).to.not.eq(true);
  });

  // Fails for the same store when the value was computed before the bump and written after it.
  it('keeps a value computed before a bump invalid after the bumped key expired', async () => {
    const before = await entry(['a']);
    await replica.bump(bump('a'));
    await store.set('k', before);
    await connection.client.del(versionKey(connection.keyPrefix, 'a'));
    expect((await store.get('k'))?.valid).to.not.eq(true);
  });

  // Fails for a counter that starts again once its key (or a per-tag key) is lost: it hands out a number an entry in
  // flight still holds.
  it('gives a tag whose key is gone a token it never had, and an entry stored under it is valid', async () => {
    const [first] = await store.versions(['a']);
    await store.bump(bump('a'));
    const [second] = await store.versions(['a']);
    await connection.client.del(versionKey(connection.keyPrefix, 'a'));
    const [third] = await store.versions(['a']);
    expect([third === first, third === second]).to.deep.eq([false, false]);
    await store.set('k', await entry(['a']));
    expect((await store.get('k'))?.valid).to.eq(true);
  });

  // Fails without the check: on a cluster node the entries of that node's slots are read while their bumps fail on the
  // keys of other nodes, so an invalidated entry could stay readable.
  it('refuses to work on a Redis Cluster node, so the cache reads a miss for every call', async () => {
    sinon.stub(connection.client, 'info').resolves('# Cluster\r\ncluster_enabled:1\r\n');
    const onCluster = await openStore(app);
    const refused = await Promise.allSettled([onCluster.get('k'), onCluster.set('k', await entry([])), onCluster.delete('k'), onCluster.versions(['a']), onCluster.bump(bump('a'))]);
    expect(refused.map((result) => result.status === 'rejected' && result.reason instanceof CacheConfigError)).to.deep.eq([true, true, true, true, true]);
  });

  // Fails for a check that keeps an INFO failure (the second call rejects) and for one that asks on every call (3).
  it('asks INFO once, and again after INFO failed', async () => {
    const info = sinon.stub(connection.client, 'info');
    info.onFirstCall().rejects(new Error('ERR unknown command'));
    info.resolves('# Cluster\r\ncluster_enabled:0\r\n');
    const fresh = await openStore(app);
    await fresh.versions(['a']).catch(() => undefined);
    await fresh.versions(['a']);
    await fresh.get('k');
    expect(info.callCount).to.eq(2);
  });

  // cache.maxTtl may be any non-negative number; Redis refuses a PX or PEXPIRE that is not a positive integer, which the
  // mock accepts, so the test reads the milliseconds the store sends.
  it('sends Redis a positive integer of milliseconds when maxTtl is not one', async () => {
    const bySha = sinon.spy(connection.client, 'evalsha');
    const sets = sinon.spy(connection.client, 'set');
    for (const maxTtl of [1500.5, 0]) {
      const odd = await openStore(app, maxTtl);
      await odd.versions(['a']);
      await odd.bump(bump('b'));
      await odd.set('k', await entry([], { ttlMs: 60_000 }));
    }
    // evalsha(sha, numkeys, key, ttl, nonce) for one key.
    const sent = [...bySha.getCalls().map((call) => call.args[3]), ...sets.getCalls().map((call) => call.args[3])];
    expect(sent).to.deep.eq(['1501', '1501', '1', '1', 1501, 1]);
  });

  it('deletes an entry, and reads a malformed one as absent and removes it', async () => {
    await store.set('k', await entry([]));
    await store.delete('k');
    await store.delete('missing');
    expect(await store.get('k')).to.eq(undefined);
    // The script finds the first one malformed; the second passes it, and only decodeEntry() sees the wrong third line.
    for (const bad of ['not an entry', '\n\nnot three times\nAQ==']) {
      await connection.client.set(entryKey(connection.keyPrefix, 'bad'), bad);
      expect(await store.get('bad')).to.eq(undefined);
      expect(await connection.client.exists(entryKey(connection.keyPrefix, 'bad'))).to.eq(0);
    }
  });

  it('rejects when Redis answers another number of versions than it was asked for', async () => {
    sinon.stub(connection.client, 'evalsha').resolves('only-one');
    expect(await store.versions(['a', 'b']).catch(String)).to.contain('1 versions for 2 tags');
  });
});
