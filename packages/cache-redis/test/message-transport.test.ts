import 'mocha';
import { randomBytes } from 'node:crypto';
import { Socket, createServer } from 'node:net';
import { inspect } from 'node:util';
import { expect } from 'chai';
import { ReplyError } from 'ioredis';
import type { Redis } from 'ioredis';
import sinon from 'sinon';
import { Perf } from '@spinajs/log-common';
import { InProcessTransport, MessageBus, MessageTransport } from '@spinajs/message-bus';
import type { BusEnvelope } from '@spinajs/message-bus';
import { ProcessBus } from '@spinajs/message-bus/testing';
import { FakeRedis, array, bulk, error, int, ok } from '@spinajs/redis/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { RedisCacheConnection, RedisMessageTransport, RedisTagBus } from '../src/index.js';
import { bumpChannel, messageChannel } from '../src/keys.js';
import { mockApp, settle, until } from './support.js';

// ioredis types ReplyError as any.
const refusal = (): Error => new (ReplyError as new (message: string) => Error)('NOPERM No permissions to access a channel');
const nothing = (): void => undefined;
const subscribed = (channel: string, ...messages: string[]): string =>
  array([bulk('subscribe'), bulk(channel), int(1)]) + messages.map((text) => array([bulk('message'), bulk(channel), bulk(text)])).join('');

describe('RedisMessageTransport', () => {
  let app: TestApp;
  let transport: RedisMessageTransport;
  let lines: string[];

  const start = async (from: TestApp): Promise<void> => {
    app = from;
    transport = await app.resolve(RedisMessageTransport);
    lines = [];
    const warn = (variables: object, text: string): number => lines.push(`${text} ${inspect(variables, { depth: null, showHidden: true })}`);
    Object.defineProperty(transport, 'Log', { value: { warn, warnOnce: (key: string, variables: object, text: string) => warn(variables, `${key} ${text}`) } });
  };

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  describe('on ioredis-mock', () => {
    let connection: RedisCacheConnection;
    let gaps: number;
    let heard: BusEnvelope[];

    beforeEach(async () => {
      await start(await mockApp());
      connection = await app.resolve(RedisCacheConnection);
      gaps = 0;
      heard = [];
    });

    const listen = async (): Promise<{ subscriber: Redis; leave: () => void; created: sinon.SinonSpy }> => {
      const created = sinon.spy(connection, 'duplicate');
      const leave = await transport.listen(
        (message) => heard.push(message),
        () => (gaps += 1),
      );
      return { subscriber: created.returnValues[0], leave, created };
    };

    it('carries a message to the other processes, with fields a newer version added, and no bus hears its own', async () => {
      const [a, b] = [new ProcessBus(transport), new ProcessBus(transport)];
      const [toA, toB]: [string[], string[]] = [[], []];
      a.subscribe(({ tags }) => toA.push(...tags), nothing);
      b.subscribe(({ tags }) => toB.push(...tags), nothing);
      await Promise.all([a.live(), b.live(), listen()]);

      await a.publish(['t:1', 'zażółć']);
      await transport.send(Object.assign({ origin: 'newer', tags: ['t:2'] }, { version: 2 }));
      await until(() => heard.length === 2 && toB.length === 3);
      expect([toA, toB]).to.deep.eq([
        ['t:1', 'zażółć', 't:2'],
        ['t:1', 'zażółć', 't:2'],
      ]);
      expect(heard[1]).to.deep.eq({ origin: 'newer', tags: ['t:2'], version: 2 });
      await Promise.all([a.dispose(), b.dispose()]);
    });

    it('works beside RedisTagBus on one keyPrefix: neither hears the other', async () => {
      const bumps: string[] = [];
      const old = new RedisTagBus().useConnection(connection);
      old.subscribe((list) => bumps.push(...list.map(({ tag }) => tag)));
      await Promise.all([new Promise<void>((resolve) => void old.onGap(resolve)), listen()]);
      expect(messageChannel(connection.keyPrefix)).to.eq('cache:messages').and.not.eq(bumpChannel(connection.keyPrefix));

      await old.publish([{ tag: 'old', version: '1' }]);
      await transport.send({ origin: 'x', tags: ['new'] });
      await until(() => bumps.length > 0 && heard.length > 0);
      await settle();
      expect([bumps, heard, lines]).to.deep.eq([['old'], [{ origin: 'x', tags: ['new'] }], []]);
    });

    it('drops and counts a message it cannot read, and logs no part of it', async () => {
      const count = sinon.spy(Perf, 'count');
      await listen();
      const bad = ['SECRET', '["SECRET"]', 'null', '{"origin":"SECRET"}', '{"origin":1,"tags":["SECRET"]}', '{"origin":"x","tags":["SECRET",1]}'];
      for (const text of bad) await connection.client.publish(messageChannel(connection.keyPrefix), text);
      await transport.send({ origin: 'x', tags: ['t:1'] });
      await until(() => heard.length > 0);

      expect(heard).to.deep.eq([{ origin: 'x', tags: ['t:1'] }]);
      expect(count.args).to.deep.eq(bad.map(() => ['messageBus.unreadable', 1]));
      expect(lines).to.have.length(bad.length);
      expect(lines.join()).to.contain('unreadable:cache:messages').and.contain('cannot read').and.not.contain('SECRET');
    });

    it('reports no gap at the start, and one after each later subscription once Redis confirmed it', async () => {
      const { subscriber } = await listen();
      expect(gaps).to.eq(0);
      const confirmed = Promise.withResolvers<number>();
      const subscribe = sinon.stub(subscriber, 'subscribe').returns(confirmed.promise);
      subscriber.emit('ready');
      await settle();
      expect([subscribe.callCount, gaps]).to.deep.eq([1, 0]);
      confirmed.resolve(1);
      await settle();
      expect(gaps).to.eq(1);
    });

    it('asks a Redis that refuses SUBSCRIBE again on the same connection, after 1 s and then up to 30 s, and logs it once', async () => {
      const { subscriber } = await listen();
      const disconnect = sinon.spy(subscriber, 'disconnect');
      const subscribe = sinon.stub(subscriber, 'subscribe').rejects(refusal());
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const timers = sinon.spy(clock, 'setTimeout');
      subscriber.emit('ready');
      for (let i = 0; i < 6; i += 1) {
        await settle();
        clock.next();
      }
      await settle();
      expect(timers.args.map(([, delay]) => delay)).to.deep.eq([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
      expect([lines.length, disconnect.called, gaps]).to.deep.eq([1, false, 0]);

      subscriber.emit('close');
      expect(clock.countTimers()).to.eq(0);
      subscribe.resolves(1);
      subscriber.emit('ready');
      await settle();
      expect(gaps).to.eq(1);
      subscribe.rejects(refusal());
      subscriber.emit('ready');
      await settle();
      expect([timers.lastCall.args[1], lines.length]).to.deep.eq([1000, 2]);
    });

    it('takes a new connection when SUBSCRIBE gets no answer', async () => {
      const { subscriber } = await listen();
      const disconnect = sinon.stub(subscriber, 'disconnect');
      sinon.stub(subscriber, 'subscribe').rejects(new Error('Command timed out'));
      subscriber.emit('ready');
      await settle();
      expect([disconnect.args, gaps, lines.length]).to.deep.eq([[[true]], 0, 1]);
    });

    it('leaves with the function listen() gave, and opens no connection after dispose', async () => {
      const { subscriber, leave, created } = await listen();
      const ended = new Promise<void>((resolve) => subscriber.once('end', resolve));
      leave();
      await ended;
      await app.dispose();
      const outcome = await transport.listen(nothing, nothing).catch(String);
      expect([outcome, created.callCount]).to.deep.eq(['Error: the Redis message transport is disposed', 1]);
    });

    it('says nothing about a SUBSCRIBE that dispose cut off', async () => {
      const { subscriber } = await listen();
      const cut = Promise.withResolvers<number>();
      sinon.stub(subscriber, 'subscribe').returns(cut.promise);
      subscriber.emit('ready');
      await app.dispose();
      cut.reject(new Error('Connection is closed.'));
      await settle();
      expect(lines).to.deep.eq([]);
    });
  });

  it('is the transport only where the application registers it', async () => {
    app = await mockApp();
    expect(await (await app.resolve(MessageBus)).transport()).to.be.instanceOf(InProcessTransport);
    await app.dispose();

    app = await mockApp();
    app.container.register(RedisMessageTransport).as(MessageTransport);
    const bus = await app.resolve(MessageBus);
    await new Promise<void>((resolve) => void bus.subscribe(nothing, resolve));
    expect(await bus.transport()).to.be.instanceOf(RedisMessageTransport);
  });

  describe('on a server that breaks the connection', () => {
    const fake = new FakeRedis();
    const password = `pw-${randomBytes(16).toString('hex')}`;

    const boot = async (redis: Record<string, unknown> = {}): Promise<void> =>
      start(await createTestApp({ config: { cache: { redis: { host: '127.0.0.1', port: fake.port, password, ...redis } } } }));

    beforeEach(async () => {
      fake.seen.length = 0;
      await fake.open();
    });
    afterEach(() => fake.close());

    it('subscribes again and reports one gap after the connection is back, also with lazyConnect and a keyPrefix', async () => {
      let drop = true;
      fake.rule = (name, [channel]) => {
        if (name !== 'subscribe') return undefined;
        const reply = drop ? { close: subscribed(channel) } : subscribed(channel, '{"origin":"x","tags":["t:1"]}');
        drop = false;
        return reply;
      };
      await boot({ lazyConnect: true, keyPrefix: 'shop:' });
      const seen: string[] = [];
      await transport.listen(
        ({ tags }) => seen.push(...tags),
        () => seen.push('gap'),
      );
      await until(() => seen.length === 2);
      await settle();
      expect([...seen].sort()).to.deep.eq(['gap', 't:1']);
      expect(fake.seen.filter(([name]) => name === 'subscribe').map(([, channel]) => channel)).to.deep.eq(['shop:messages', 'shop:messages']);
    });

    it('keeps the connection that listens alive after 30 s of silence, or as cache.redis says', async () => {
      fake.rule = (name, [channel]) => (name === 'subscribe' ? subscribed(channel) : undefined);
      const keepAlive = sinon.spy(Socket.prototype, 'setKeepAlive');
      await boot();
      await transport.listen(nothing, nothing);
      expect(keepAlive.lastCall.args).to.deep.eq([true, 30_000]);
      await app.dispose();
      await boot({ keepAlive: 5000 });
      await transport.listen(nothing, nothing);
      expect(keepAlive.lastCall.args).to.deep.eq([true, 5000]);
    });

    // ioredis starts a timer of `disconnectTimeout` for it, which keeps the process alive.
    it('does not end the connection that listens again when the bus leaves after the connection closed', async () => {
      fake.rule = (name, [channel]) => (name === 'subscribe' ? subscribed(channel) : name === 'quit' ? { close: ok } : undefined);
      await boot();
      const created = sinon.spy(await app.resolve(RedisCacheConnection), 'duplicate');
      const leave = await transport.listen(nothing, nothing);
      const ended = new Promise<void>((resolve) => created.returnValues[0].once('end', resolve));
      await app.dispose();
      await ended;
      const timers = sinon.spy(globalThis, 'setTimeout');
      leave();
      expect(timers.called).to.eq(false);
    });

    it('connects no more once the app is disposed while Redis is away', async () => {
      fake.rule = (name, [channel]) => (name === 'subscribe' ? subscribed(channel) : undefined);
      await boot();
      await transport.listen(nothing, nothing);
      const { port } = fake;
      await fake.close();
      // Long enough for a failed attempt or two; what connects after dispose() reaches the next server on the port.
      await new Promise((resolve) => setTimeout(resolve, 200));
      await app.dispose();
      let connections = 0;
      const next = createServer((socket) => {
        connections += 1;
        socket.destroy();
      });
      await new Promise<void>((resolve) => next.listen(port, '127.0.0.1', resolve));
      await new Promise((resolve) => setTimeout(resolve, 500));
      await new Promise((resolve) => next.close(resolve));
      expect([connections, lines]).to.deep.eq([0, []]);
    });

    it('rejects a refused message without its tags', async () => {
      fake.rule = (name, args) => (name === 'publish' ? error(`ERR unknown command 'publish', with args beginning with: ${args.map((arg) => `'${arg}' `).join('')}`) : undefined);
      await boot();
      const failure: unknown = await transport.send({ origin: 'x', tags: ['SECRET'] }).catch((reason: unknown) => reason);
      expect(failure).to.be.instanceOf(Error);
      expect(inspect(failure, { depth: null, showHidden: true }))
        .to.contain('unknown command')
        .and.not.contain('SECRET');
    });
  });
});
