import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { ReplyError } from 'ioredis';
import { CacheService, cache, preferredTagBus, stampBumps } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import type { TestApp } from '@spinajs/testing';
import { RedisCacheConnection, RedisCacheStore, RedisTagBus } from '../src/index.js';
import { bumpChannel } from '../src/keys.js';
import { HOUR, mockApp, settle, until } from './support.js';

// ioredis types ReplyError as any.
const refusal = (): Error => new (ReplyError as new (message: string) => Error)('NOPERM this user has no permissions to access one of the channels used as arguments');

const gapCounter = (bus: RedisTagBus): (() => number) => {
  let gaps = 0;
  bus.onGap(() => (gaps += 1));
  return () => gaps;
};

describe('RedisTagBus (ioredis-mock)', () => {
  let app: TestApp;
  let connection: RedisCacheConnection;

  beforeEach(async () => {
    app = await mockApp();
    connection = await app.resolve(RedisCacheConnection);
  });

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  it('delivers what one process publishes to every subscriber of every process, its own included, with the version it was published with', async () => {
    const a = new RedisTagBus().useConnection(connection);
    const b = new RedisTagBus().useConnection(connection);
    const [aGaps, bGaps] = [gapCounter(a), gapCounter(b)];
    const toA: TagBump[] = [];
    const toB: TagBump[] = [];
    a.subscribe((bumps) => toA.push(...bumps));
    b.subscribe((bumps) => toB.push(...bumps));
    await until(() => aGaps() === 1 && bGaps() === 1);
    const published = stampBumps(['any:t', 'row:t:1']);
    await a.publish(published);
    await until(() => toA.length === 2 && toB.length === 2);
    // The TagBus contract: a bump arrives with the stamp it was published with, at the publisher too, which skips its
    // own echo by the stamps it remembers.
    expect(toA).to.deep.eq(published);
    expect(toB).to.deep.eq(published);
  });

  it('stops delivering after unsubscribe, and ignores a failing subscriber and a message that is not a list of bumps', async () => {
    const bus = new RedisTagBus().useConnection(connection);
    const gaps = gapCounter(bus);
    const seen: string[] = [];
    bus.subscribe(() => {
      throw new Error('bad subscriber');
    });
    const stop = bus.subscribe((bumps) => seen.push(...bumps.map((bump) => bump.tag)));
    await until(() => gaps() === 1);
    await connection.client.publish(bumpChannel(connection.keyPrefix), 'not json');
    await connection.client.publish(bumpChannel(connection.keyPrefix), '[["a"]]');
    await bus.publish([{ tag: 'one', version: '1' }]);
    await until(() => seen.length === 1);
    stop();
    await bus.publish([{ tag: 'two', version: '2' }]);
    await settle();
    expect(seen).to.deep.eq(['one']);
  });

  // Fails for a bus that reports only a re-subscription (gaps() stays 0), and for one that replays past gaps to a
  // listener added later.
  it('reports a gap after every subscription, the first one included, to the listeners registered at that moment', async () => {
    const created = sinon.spy(connection, 'createSubscriber');
    const bus = new RedisTagBus().useConnection(connection);
    const gaps = gapCounter(bus);
    await until(() => gaps() === 1);
    const late = gapCounter(bus);
    await settle();
    expect(late()).to.eq(0);
    created.returnValues[0].emit('ready');
    await until(() => gaps() === 2 && late() === 1);
  });

  it('reports the gap only after Redis confirmed the subscription', async () => {
    const created = sinon.spy(connection, 'createSubscriber');
    const bus = new RedisTagBus().useConnection(connection);
    const gaps = gapCounter(bus);
    await until(() => gaps() === 1);
    const subscriber = created.returnValues[0];
    let confirm: () => void = () => undefined;
    const confirmed = new Promise<void>((resolve) => {
      confirm = resolve;
    });
    const subscribe = subscriber.subscribe.bind(subscriber);
    const held = sinon.stub(subscriber, 'subscribe').callsFake(async (...channels: (string | Buffer)[]) => {
      await confirmed;
      return subscribe(...channels);
    });
    subscriber.emit('ready');
    await until(() => held.called);
    await settle();
    expect(gaps()).to.eq(1);
    confirm();
    await until(() => gaps() === 2);
  });

  it('keeps the connection when Redis refuses SUBSCRIBE, and asks again on it later', async () => {
    const created = sinon.spy(connection, 'createSubscriber');
    const bus = new RedisTagBus().useConnection(connection);
    const gaps = gapCounter(bus);
    await until(() => gaps() === 1);
    const subscriber = created.returnValues[0];
    const disconnect = sinon.spy(subscriber, 'disconnect');
    const refused = sinon.stub(subscriber, 'subscribe').rejects(refusal());
    subscriber.emit('ready');
    await until(() => refused.calledOnce);
    subscriber.emit('ready');
    await until(() => refused.calledTwice);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(disconnect.called).to.eq(false);
    expect(gaps()).to.eq(1);
    refused.restore();
    await until(() => gaps() === 2, 3000);
  });

  it('drops the pending retry of a refused SUBSCRIBE when the connection is ready again', async () => {
    const created = sinon.spy(connection, 'createSubscriber');
    const bus = new RedisTagBus().useConnection(connection);
    const gaps = gapCounter(bus);
    await until(() => gaps() === 1);
    const subscriber = created.returnValues[0];
    const refused = sinon.stub(subscriber, 'subscribe').rejects(refusal());
    subscriber.emit('ready');
    await until(() => refused.calledOnce);
    refused.restore();
    subscriber.emit('ready');
    await until(() => gaps() === 2);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(gaps()).to.eq(2);
  });

  it('reconnects when SUBSCRIBE fails without an answer from Redis, and reports no gap', async () => {
    const created = sinon.spy(connection, 'createSubscriber');
    const bus = new RedisTagBus().useConnection(connection);
    const gaps = gapCounter(bus);
    await until(() => gaps() === 1);
    const subscriber = created.returnValues[0];
    const disconnect = sinon.stub(subscriber, 'disconnect');
    sinon.stub(subscriber, 'subscribe').rejects(new Error('Command timed out'));
    subscriber.emit('ready');
    await until(() => disconnect.called);
    expect(disconnect.firstCall.args).to.deep.eq([true]);
    expect(gaps()).to.eq(1);
  });

  it('closes its subscriber connection when the app is disposed', async () => {
    const created = sinon.spy(connection, 'createSubscriber');
    new RedisTagBus().useConnection(connection);
    const ended = new Promise<void>((resolve) => created.returnValues[0].once('end', () => resolve()));
    await app.dispose();
    await ended;
  });

  it('is the bus of a CacheService only where cache.bus names it', async () => {
    expect(preferredTagBus(['InProcessTagBus', 'RedisTagBus'])).to.eq('InProcessTagBus');
    await app.dispose();
    app = await mockApp({ bus: 'RedisTagBus' });
    expect((await app.resolve(CacheService)).bus).to.be.instanceOf(RedisTagBus);
  });

  it('after a reconnect the memory tier is dropped, so a bump the bus lost is seen through Redis', async () => {
    await app.dispose();
    app = await mockApp({ bus: 'RedisTagBus', caches: { shared: { store: 'TieredCacheStore', lower: 'RedisCacheStore' } } });
    connection = await app.resolve(RedisCacheConnection);
    const created = sinon.spy(connection, 'createSubscriber');
    const gaps = gapCounter(await app.resolve(RedisTagBus));
    await app.resolve(CacheService);
    await until(() => gaps() === 1);
    await cache('shared').set('k', 7, { ttl: '1m', tags: ['any:t'] });
    // Another process's write: it bumps Redis, and its message never arrives here.
    await new RedisCacheStore().useConnection(connection, HOUR).bump([{ tag: 'any:t', version: 'lost' }]);
    expect(await cache('shared').get('k')).to.eq(7);
    created.returnValues[0].emit('ready');
    await until(() => gaps() === 2);
    await settle();
    expect(await cache('shared').get('k')).to.eq(undefined);
  });
});
