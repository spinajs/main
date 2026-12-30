import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { Injectable, NewInstance } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { MessageBus, MessageTransport } from '@spinajs/message-bus';
import type { Redis } from 'ioredis';
import { RedisCacheConnection, RedisCacheStore, RedisMessageTransport, RedisTagBus } from '../src/index.js';
import { versionKey } from '../src/keys.js';
import { openStore, until } from './support.js';

// Only a Redis provided for this suite: it runs SCRIPT FLUSH, which is server-wide.
const URL = process.env.CACHE_REDIS_URL;
const MINUTE = 60_000;

async function removeKeys(client: Redis, pattern: string): Promise<void> {
  let cursor = '0';
  do {
    const [next, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
    if (keys.length > 0) await client.del(...keys);
    cursor = next;
  } while (cursor !== '0');
}

/** Settles for every caller once `parties` callers arrived: both first readers have read before either writes. */
function meeting(parties: number): () => Promise<void> {
  let arrived = 0;
  let open: () => void = () => undefined;
  const all = new Promise<void>((resolve) => {
    open = resolve;
  });
  return () => {
    arrived += 1;
    if (arrived === parties) open();
    return all;
  };
}

/** The wrong versions(): GET, then SET for a tag without a key, two commands; `bothRead` lets every caller GET first. */
@NewInstance()
@Injectable()
class GetThenSetStore extends RedisCacheStore {
  public bothRead: () => Promise<void>;

  public override async versions(tags: readonly string[]): Promise<readonly string[]> {
    const keys = tags.map((tag) => versionKey(this.Connection.keyPrefix, tag));
    const found = await this.Connection.client.mget(keys);
    await this.bothRead();
    return Promise.all(
      keys.map(async (key, i) => {
        const version = found.at(i);
        if (typeof version === 'string') return version;
        const token = randomUUID();
        await this.Connection.client.set(key, token, 'PX', MINUTE);
        return token;
      }),
    );
  }
}

async function getThenSet(app: TestApp, bothRead: () => Promise<void>): Promise<GetThenSetStore> {
  const store = await app.resolve(GetThenSetStore);
  await store.configure({ maxTtlMs: MINUTE });
  store.bothRead = bothRead;
  return store;
}

/** Two first readers of `tag`, one per store; whether they hold one token, and whether an entry of the first is valid for the second. */
async function firstReaders(mine: RedisCacheStore, theirs: RedisCacheStore, tag: string): Promise<{ oneToken: boolean; sharedEntry: boolean }> {
  const [[a], [b]] = await Promise.all([mine.versions([tag]), theirs.versions([tag])]);
  await mine.set(`entry-${tag}`, { value: new Uint8Array([7]), tags: [tag], versions: [a], storedAt: Date.now(), ttlMs: 10_000, swrMs: 0 });
  return { oneToken: a === b, sharedEntry: (await theirs.get(`entry-${tag}`))?.valid === true };
}

describe('@spinajs/cache-redis against a Redis server (CACHE_REDIS_URL)', function () {
  this.timeout(30_000);
  const keyPrefix = `cache-test:${randomUUID()}:`;
  let app: TestApp | undefined;
  let connection: RedisCacheConnection;

  before(async function () {
    if (URL === undefined || URL === '') {
      process.stdout.write('  @spinajs/cache-redis server suite skipped: CACHE_REDIS_URL is not set (docs/cache-redis/01-tag-bus.md)\n');
      this.skip();
    }
    app = await createTestApp({ config: { cache: { ttlJitter: 0, redis: { url: URL, keyPrefix } } } });
    connection = await app.resolve(RedisCacheConnection);
  });

  after(async () => {
    if (app === undefined) return;
    sinon.restore();
    await removeKeys(connection.client, `${keyPrefix}*`);
    await app.dispose();
  });

  it('checks versions in the Lua read, keeps every byte, and loads the script again after SCRIPT FLUSH', async () => {
    const store = await openStore(app!, MINUTE);
    const elsewhere = await openStore(app!, MINUTE);
    const bytes = Array.from({ length: 256 }, (_, i) => i);
    await store.set('k', { value: Uint8Array.from(bytes), tags: ['a', 'b,c'], versions: await store.versions(['a', 'b,c']), storedAt: Date.now(), ttlMs: 10_000, swrMs: 0 });
    const read = await store.get('k');
    expect([read?.valid, [...(read?.entry.value ?? [])]]).to.deep.eq([true, bytes]);
    await connection.client.script('FLUSH');
    await elsewhere.bump([{ tag: 'b,c', version: 'x' }]);
    expect((await store.get('k'))?.valid).to.eq(false);
    expect(await store.get('k')).to.eq(undefined);
  });

  // Fails for a fixed version of a missing key and for a counter that starts again (see store.test.ts).
  it('keeps a version for maxTtl after its last read or bump, and gives a tag whose key is gone a token it never had', async () => {
    const store = await openStore(app!, MINUTE);
    const [first] = await store.versions(['t']);
    expect(await connection.client.pttl(versionKey(keyPrefix, 't'))).to.be.within(1, MINUTE);
    await store.bump([{ tag: 't', version: '1' }]);
    const [second] = await store.versions(['t']);
    await connection.client.del(versionKey(keyPrefix, 't'));
    const [third] = await store.versions(['t']);
    expect([second === first, third === first, third === second]).to.deep.eq([false, false, false]);
  });

  // Fails for a store that reads a missing version key as a fixed version.
  it('reads an entry as invalid when the version key of one of its tags is gone (evicted, expired, flushed)', async () => {
    const store = await openStore(app!, MINUTE);
    const elsewhere = await openStore(app!, MINUTE);
    await store.set('gone', { value: new Uint8Array([1]), tags: ['g'], versions: await store.versions(['g']), storedAt: Date.now(), ttlMs: 10_000, swrMs: 0 });
    await elsewhere.bump([{ tag: 'g', version: 'x' }]);
    await connection.client.del(versionKey(keyPrefix, 'g'));
    expect((await store.get('gone'))?.valid).to.not.eq(true);
  });

  // Two connections, each with a socket of its own, are where two first readers can race. Fails for a versions() that
  // reads and writes a missing key in two commands (GET, then SET): both miss, both write, and they hold two tokens;
  // the GetThenSetStore half shows it on this server.
  it('hands two connections that read a tag without a key at the same moment one token, and an entry of one is valid for the other', async () => {
    const other = await createTestApp({ scope: 'child', config: { cache: { ttlJitter: 0, redis: { url: URL, keyPrefix } } } });
    try {
      const second = await other.resolve(RedisCacheConnection);
      expect(second.client).to.not.eq(connection.client);
      const product = await firstReaders(await openStore(app!, MINUTE), await openStore(other, MINUTE), 'first-readers');
      expect(product).to.deep.eq({ oneToken: true, sharedEntry: true });
      const bothRead = meeting(2);
      const mutant = await firstReaders(await getThenSet(app!, bothRead), await getThenSet(other, bothRead), 'first-readers-mutant');
      expect(mutant.oneToken).to.eq(false);
    } finally {
      await other.dispose();
    }
  });

  it('delivers bumps between two subscriber connections and reports a gap after a real reconnect', async () => {
    const created = sinon.spy(connection, 'duplicate');
    const a = new RedisTagBus().useConnection(connection);
    const b = new RedisTagBus().useConnection(connection);
    let aGaps = 0;
    let bGaps = 0;
    a.onGap(() => (aGaps += 1));
    b.onGap(() => (bGaps += 1));
    const toA: string[] = [];
    const toB: string[] = [];
    a.subscribe((bumps) => toA.push(...bumps.map((bump) => bump.tag)));
    b.subscribe((bumps) => toB.push(...bumps.map((bump) => bump.tag)));
    // Both subscriptions must be live before the publish: pub/sub keeps nothing for a subscriber that is late.
    await until(() => aGaps === 1 && bGaps === 1, 5000);
    await a.publish([{ tag: 'any:t', version: 'v1' }]);
    await until(() => toA.length === 1 && toB.length === 1, 5000);
    created.returnValues[0].disconnect(true);
    await until(() => aGaps === 2, 15_000);
    // autoResubscribe is off, so only the SUBSCRIBE the bus sent after the reconnect can deliver this one to `a`.
    await b.publish([{ tag: 'after', version: 'v2' }]);
    await until(() => toA.includes('after') && toB.includes('after'), 5000);
    expect(toA).to.deep.eq(['any:t', 'after']);
  });

  it('carries messages of the message bus between two applications, and reports a gap after the server cut the subscribers', async () => {
    const heard: string[][] = [[], []];
    const apps: TestApp[] = [];
    try {
      const buses: MessageBus[] = [];
      for (const seen of heard) {
        const one = await createTestApp({
          scope: 'child',
          config: { cache: { redis: { url: URL, keyPrefix } } },
          register: (container) => container.register(RedisMessageTransport).as(MessageTransport),
        });
        apps.push(one);
        const bus = await one.resolve(MessageBus);
        await new Promise<void>((resolve) => {
          bus.subscribe(
            ({ tags }) => seen.push(...tags),
            () => resolve(void seen.push('gap')),
          );
        });
        buses.push(bus);
      }
      await buses[0].publish(['a']);
      await until(() => heard[1].includes('a'), 5000);
      await connection.client.client('KILL', 'TYPE', 'pubsub');
      await until(() => heard.every((seen) => seen.filter((what) => what === 'gap').length === 2), 15_000);
      await buses[1].publish(['b']);
      await until(() => heard[0].includes('b'), 5000);
      expect(heard).to.deep.eq([
        ['gap', 'a', 'gap', 'b'],
        ['gap', 'a', 'gap', 'b'],
      ]);
    } finally {
      for (const one of apps) await one.dispose();
    }
  });
});
