/* eslint-disable @typescript-eslint/no-explicit-any */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { IQueueJob, IQueueMessage, PermanentJobFailure, QueueMessageType, RedeliverLater, queueRedelivery } from '@spinajs/queue';
import { conformanceRouting, deadLetterBody, describeQueueTransportConformance, type TransportHarness } from '@spinajs/queue/testing';
import type { Options } from 'amqplib';
import { DateTime } from 'luxon';
import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import * as sinon from 'sinon';
import { InvalidArgument } from '@spinajs/exceptions';
import { EventEmitter } from 'events';
import { AmqpQueueClient, forcedDelayBucket } from '../src/connection.js';
import { clientOptions } from './support/client-options.js';

chai.use(chaiAsPromised);

// unique across channels, as a broker's are
let consumerTags = 0;

/**
 * Minimal in-memory fake of the amqplib parts AmqpQueueClient uses, so the retry / dead-letter /
 * confirm / reconnect logic can be tested deterministically with no broker.
 */
class FakeChannel extends EventEmitter {
  public asserts: { name: string; opts?: any }[] = [];
  public deletedQueues: string[] = [];
  public failAssertTimes = 0;
  public exchanges: { name: string; type: string; opts?: any }[] = [];
  public binds: { queue: string; exchange: string; key: string }[] = [];
  public published: { exchange: string; routingKey: string; content: Buffer; options: any }[] = [];
  public sent: { queue: string; content: Buffer; options: any }[] = [];
  /** The last consumer of each queue; `consumersByTag` has them all. */
  public consumers = new Map<string, (m: any) => void>();
  /** Holds every consume() until it resolves, as a slow round trip does. */
  public consumeGate?: Promise<void>;
  public consumersByTag = new Map<string, { queue: string; receive: (m: any) => void }>();
  public acked: any[] = [];
  public nacked: { msg: any; requeue?: boolean }[] = [];
  public prefetchValue?: number;
  public closed = false;
  public failPublishTimes = 0;
  /** Holds the confirms: close() rejects those still waiting, as amqplib does. */
  public unconfirmed?: ((err: Error) => void)[];
  private tag = 0;

  public async prefetch(n: number) {
    this.prefetchValue = n;
  }
  public async assertQueue(name: string, opts?: any) {
    if (this.failAssertTimes > 0) {
      this.failAssertTimes--;
      throw new Error('assert failed');
    }
    const q = name || `amq.gen-${++this.tag}`;
    this.asserts.push({ name: q, opts });
    return { queue: q };
  }
  public async assertExchange(name: string, type: string, opts?: any) {
    this.exchanges.push({ name, type, opts });
    return { exchange: name };
  }
  public async bindQueue(queue: string, exchange: string, key: string) {
    this.binds.push({ queue, exchange, key });
  }
  public publish(exchange: string, routingKey: string, content: Buffer, options: any, cb?: (err: any) => void) {
    this.published.push({ exchange, routingKey, content, options });
    if (this.failPublishTimes > 0) {
      this.failPublishTimes--;
      if (cb) cb(new Error('transient publish failure'));
      return true;
    }
    if (cb && this.unconfirmed) this.unconfirmed.push(cb);
    else if (cb) cb(null); // broker ack
    return true;
  }
  public sendToQueue(queue: string, content: Buffer, options: any) {
    this.sent.push({ queue, content, options });
    return true;
  }
  public async consume(queue: string, onMsg: (m: any) => void) {
    await this.consumeGate;
    const consumerTag = `ct-${++consumerTags}`;
    const receive = (m: { fields: object } | null) => onMsg(m && Object.assign(m, { fields: { ...m.fields, consumerTag } }));
    this.consumers.set(queue, receive);
    this.consumersByTag.set(consumerTag, { queue, receive });
    return { consumerTag };
  }
  /** Deliveries still arrive until the broker answers. A tag of an earlier channel is unknown here, and cancels nothing. */
  public async cancel(consumerTag: string) {
    await new Promise((resolve) => setImmediate(resolve));
    const cancelled = this.consumersByTag.get(consumerTag);
    if (!cancelled) return;
    this.consumersByTag.delete(consumerTag);
    const left = [...this.consumersByTag.values()].find((c) => c.queue === cancelled.queue);
    if (left) this.consumers.set(left.queue, left.receive);
    else this.consumers.delete(cancelled.queue);
  }
  public async deleteQueue(name: string) {
    this.deletedQueues.push(name);
  }
  public ack(msg: any) {
    this.acked.push(msg);
  }
  public nack(msg: any, _allUpTo?: boolean, requeue?: boolean) {
    this.nacked.push({ msg, requeue });
  }
  public async close() {
    this.closed = true;
    this.unconfirmed?.splice(0).forEach((cb) => cb(new Error('channel closed')));
  }
}

class FakeConnection {
  public handlers = new Map<string, (...a: any[]) => void>();
  public confirmCh = new FakeChannel();
  public plainCh = new FakeChannel();
  public closed = false;
  public on(ev: string, cb: (...a: any[]) => void) {
    this.handlers.set(ev, cb);
  }
  public nextChannelFailAsserts = 0;
  public nextChannelConsumeGate?: Promise<void>;
  public async createConfirmChannel() {
    return this.confirmCh as any;
  }
  // a fresh consume channel per connect, as with a real broker, so a dropped channel's deliveries stay apart
  public async createChannel() {
    this.plainCh = new FakeChannel();
    this.plainCh.failAssertTimes = this.nextChannelFailAsserts;
    this.nextChannelFailAsserts = 0;
    this.plainCh.consumeGate = this.nextChannelConsumeGate;
    this.nextChannelConsumeGate = undefined;
    return this.plainCh as any;
  }
  public async close() {
    this.closed = true;
  }
  public fire(ev: string, ...args: any[]) {
    this.handlers.get(ev)?.(...args);
  }
}

class TestableAmqpClient extends AmqpQueueClient {
  public fake = new FakeConnection();
  // captured arguments of the last createConnection() call so tests can assert on
  // the connection target ( url string or Options.Connect object ) and socket options.
  public connectUrl?: string | Record<string, any>;
  public connectSocketOptions?: Record<string, any>;
  protected createConnection(url: string | Record<string, any>, socketOptions: Record<string, any>): Promise<any> {
    this.connectUrl = url;
    this.connectSocketOptions = socketOptions;
    return Promise.resolve(this.fake);
  }
  public get pub() {
    return this.fake.confirmCh;
  }
  public get con() {
    return this.fake.plainCh;
  }
  public get stored() {
    return this.Subscriptions.all();
  }
}

class ConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      queue: { routing: { RetryRoutedJob: { channel: '/queue/retry-src', deadLetterChannel: '/queue/retry-dlq', maxRetries: 1 } } },
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
    };
  }
}

function options(extra: Record<string, unknown> = {}) {
  return {
    host: 'localhost',
    name: `amqp-unit-${DateTime.now().toMillis()}-${Math.round(Math.random() * 1e6)}`,
    defaultQueueChannel: '/queue/default',
    defaultTopicChannel: '/topic/default',
    ...extra,
  } as any;
}

async function connected(extra: Record<string, unknown> = {}) {
  const c = new TestableAmqpClient(clientOptions(options(extra)));
  await c.resolve();
  return c;
}

function qMessage(extra: Partial<IQueueMessage> = {}): IQueueMessage {
  return { CreatedAt: DateTime.now(), Name: 'TestEvent', Type: QueueMessageType.Event, Persistent: false, Priority: 0, ...extra } as IQueueMessage;
}
function jobMessage(extra: Partial<IQueueMessage> = {}): IQueueMessage {
  return qMessage({ Name: 'TestJob', Type: QueueMessageType.Job, Persistent: true, ...extra });
}
function failingJob(extra: Partial<IQueueJob> = {}): IQueueJob {
  return { ...jobMessage(), RetryCount: 0, ...extra };
}

async function useRouting(routing: Record<string, unknown>): Promise<void> {
  DI.clearCache();
  DI.register(
    class extends FrameworkConfiguration {
      protected onLoad(): unknown {
        return { queue: { routing }, logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
      }
    },
  ).as(Configuration);
  await DI.resolve(Configuration);
}
function deliver(ch: FakeChannel, queue: string, body: unknown, headers: Record<string, any> = {}, priority?: number) {
  const onMsg = ch.consumers.get(queue)!;
  onMsg({ content: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)), properties: { headers, priority }, fields: {} });
}
const tick = () => new Promise<void>((res) => setTimeout(res, 5));

describe('amqp queue transport - unit', function () {
  beforeEach(async () => {
    DI.clearCache();
    DI.register(ConnectionConf).as(Configuration);
    await DI.resolve(Configuration);
  });

  after(() => {
    DI.unregister(ConnectionConf);
  });

  describe('connection lifecycle', () => {
    it('creates a confirm channel for publishing and a consume channel with prefetch 1', async () => {
      const c = await connected();
      expect(c.IsConnected).to.be.true;
      expect(c.con.prefetchValue).to.eq(1);
    });

    it('reconnects and replays subscriptions after a connection close', async () => {
      const c = await connected({ reconnectDelay: 10 });
      await c.subscribe('/queue/work', sinon.stub().resolves());
      expect(c.con.consumers.has('/queue/work')).to.be.true;

      c.con.consumers.clear();
      c.fake.fire('close'); // simulate dropped connection
      expect(c.IsConnected).to.be.false;

      await new Promise((r) => setTimeout(r, 40));
      expect(c.IsConnected).to.be.true;
      expect(c.con.consumers.has('/queue/work'), 'subscription should be replayed').to.be.true;
    });

    it('survives a broker channel error and reconnects when the channel closes', async () => {
      const c = await connected({ reconnectDelay: 10 });
      await c.subscribe('/queue/work', sinon.stub().resolves());
      const dead = c.con;

      expect(() => dead.emit('error', new Error('PRECONDITION_FAILED'))).to.not.throw();
      dead.emit('close');
      expect(c.IsConnected).to.be.false;

      await new Promise((r) => setTimeout(r, 40));
      expect(c.IsConnected).to.be.true;
      expect(c.con).to.not.eq(dead);
      expect(c.con.consumers.has('/queue/work')).to.be.true;
    });

    it('closes the connection when replaying subscriptions fails during a reconnect', async () => {
      const c = await connected({ reconnectDelay: 10 });
      await c.subscribe('/queue/work', sinon.stub().resolves());

      c.fake.nextChannelFailAsserts = 1;
      c.fake.fire('close');
      await new Promise((r) => setTimeout(r, 15));
      expect(c.fake.closed, 'connection of the failed attempt should be closed').to.be.true;

      await new Promise((r) => setTimeout(r, 40));
      expect(c.IsConnected).to.be.true;
    });

    it('rejects buffered and later emits on dispose', async () => {
      const c = await connected({ reconnectDelay: 1000 });
      c.fake.fire('close');

      const buffered = c.emit(jobMessage());
      await c.dispose();

      await expect(buffered).to.be.rejected;
      await expect(c.emit(jobMessage())).to.be.rejected;
    });
  });

  describe('dispose with a running handler', () => {
    /** A handler that ends when the test says so. */
    const heldHandler = () => {
      let finish!: () => void;
      let fail!: (err: Error) => void;
      const ended = new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      return { handler: sinon.stub().returns(ended), finish, fail };
    };
    /** What the consume channel had settled when it was closed. */
    const settledAtClose = (ch: FakeChannel) => {
      const seen: { acked?: number; nacked?: number } = {};
      ch.close = () => {
        Object.assign(seen, { acked: ch.acked.length, nacked: ch.nacked.length });
        return Promise.resolve();
      };
      return seen;
    };
    const isPending = (p: Promise<unknown>) => Promise.race([p.then(() => false), tick().then(() => true)]);

    it('cancels the consumer, waits for the handler and acks before the channel closes', async () => {
      const c = await connected();
      const { handler, finish } = heldHandler();
      await c.subscribe('/queue/work', handler);
      const atClose = settledAtClose(c.con);
      deliver(c.con, '/queue/work', jobMessage());

      const disposed = c.dispose();
      expect(await isPending(disposed)).to.equal(true);
      expect(c.con.consumers.has('/queue/work')).to.equal(false);
      expect(atClose).to.deep.equal({});

      finish();
      await disposed;
      expect(atClose).to.deep.equal({ acked: 1, nacked: 0 });
    });

    it('publishes the retry copy of a handler that fails meanwhile', async () => {
      const c = await connected({ retryDelay: 100 });
      const { handler, fail } = heldHandler();
      await c.subscribe('/queue/work', handler);
      const atClose = settledAtClose(c.con);
      deliver(c.con, '/queue/work', failingJob({ RetryCount: 1 }));

      const disposed = c.dispose();
      fail(new Error('boom'));
      await disposed;
      expect(c.pub.published.map((p) => p.routingKey)).to.deep.equal(['/queue/work.retry.100']);
      expect(atClose).to.deep.equal({ acked: 1, nacked: 0 });
    });

    it('lets the handler emit until it ends, and refuses emits after that', async () => {
      const c = await connected();
      await c.subscribe('/queue/work', async () => {
        await tick();
        await c.emit(jobMessage());
      });
      const atClose = settledAtClose(c.con);
      deliver(c.con, '/queue/work', jobMessage());

      await c.dispose();
      expect(c.pub.published).to.have.length(1);
      expect(atClose).to.deep.equal({ acked: 1, nacked: 0 });
      await expect(c.emit(jobMessage())).to.be.rejectedWith(/disposed/);
    });

    it('requeues a delivery that arrives while it waits', async () => {
      const c = await connected();
      const { handler, finish } = heldHandler();
      await c.subscribe('/queue/work', handler);
      deliver(c.con, '/queue/work', jobMessage());

      const disposed = c.dispose();
      deliver(c.con, '/queue/work', jobMessage());
      expect(handler.callCount).to.equal(1);
      expect(c.con.nacked.map((n) => n.requeue)).to.deep.equal([true]);
      finish();
      await disposed;
      expect(c.con.acked).to.have.length(1);
    });

    it('closes after shutdownTimeout and leaves the delivery to the broker', async () => {
      const c = await connected({ shutdownTimeout: 30 });
      await c.subscribe('/queue/work', heldHandler().handler);
      const atClose = settledAtClose(c.con);
      deliver(c.con, '/queue/work', jobMessage());

      const disposed = c.dispose();
      expect(await isPending(disposed)).to.equal(true);
      await disposed;
      expect(atClose).to.deep.equal({ acked: 0, nacked: 0 });
    });

    it('does not wait a second time when it is called again', async () => {
      const c = await connected({ shutdownTimeout: 30 });
      await c.subscribe('/queue/work', heldHandler().handler);
      deliver(c.con, '/queue/work', jobMessage());

      await c.dispose();
      expect(await isPending(c.dispose())).to.equal(false);
    });

    it('does not wait with a shutdownTimeout of 0', async () => {
      const c = await connected({ shutdownTimeout: 0 });
      await c.subscribe('/queue/work', heldHandler().handler);
      deliver(c.con, '/queue/work', jobMessage());
      expect(await isPending(c.dispose())).to.equal(false);
    });
  });

  describe('subscriptions', () => {
    it('runs the handler of every message class consuming the same channel', async () => {
      class EventA {}
      class EventB {}
      const a = sinon.stub().resolves();
      const b = sinon.stub().resolves();
      const c = await connected();
      await c.subscribe(EventA as any, a);
      await c.subscribe(EventB as any, b);

      deliver(c.con, [...c.con.consumers.keys()][0], qMessage());
      await tick();

      expect(c.con.consumers.size, 'one broker consumer per channel').to.eq(1);
      expect(a.calledOnce).to.be.true;
      expect(b.calledOnce).to.be.true;
      expect(c.con.acked.length).to.eq(1);
    });

    it('deletes the durable subscription queue on unsubscribe with removeDurable', async () => {
      const c = await connected();
      await c.subscribe('/topic/default', sinon.stub().resolves(), 'sub-1', true);

      c.unsubscribe('/topic/default', true);
      await tick();

      expect(c.con.deletedQueues).to.deep.eq(['sub-1']);
    });

    describe('unsubscribe while messages are on their way', () => {
      class OrderPlaced {}

      function gate() {
        let open!: () => void;
        const opened = new Promise<void>((resolve) => (open = resolve));
        return { opened, open };
      }

      it('gives a delivery that arrives before the cancel back to the queue', async () => {
        const c = await connected();
        const handler = sinon.stub().resolves();
        await c.subscribe(OrderPlaced as any, handler, 'billing', true);

        c.unsubscribe(OrderPlaced as any);
        deliver(c.con, 'billing', qMessage());
        await tick();

        expect(handler.called).to.be.false;
        expect(c.con.acked.length, 'acked without a handler').to.eq(0);
        expect(c.con.nacked.map((n) => n.requeue)).to.deep.eq([true]);
        expect(c.con.consumers.size).to.eq(0);
      });

      it('cancels a consumer whose start was still under way', async () => {
        const c = await connected();
        const { opened, open } = gate();
        c.con.consumeGate = opened;
        const subscribed = c.subscribe(OrderPlaced as any, sinon.stub().resolves(), 'billing', true);
        await tick();

        c.unsubscribe(OrderPlaced as any);
        open();
        await subscribed;
        await tick();

        expect(c.con.consumers.size, 'consumers left on the broker').to.eq(0);
      });

      it('deletes the durable queue of a consumer whose start was still under way with removeDurable', async () => {
        const c = await connected();
        const { opened, open } = gate();
        c.con.consumeGate = opened;
        const subscribed = c.subscribe(OrderPlaced as any, sinon.stub().resolves(), 'billing', true);

        c.unsubscribe(OrderPlaced as any, true);
        open();
        await subscribed;
        await tick();

        expect(c.con.consumers.size, 'consumers left on the broker').to.eq(0);
        expect(c.con.deletedQueues).to.deep.eq(['billing']);
      });

      it('cancels a consumer that a reconnect was starting again', async () => {
        const c = await connected({ reconnectDelay: 10 });
        const first = c.con;
        await c.subscribe(OrderPlaced as any, sinon.stub().resolves(), 'billing', true);
        const { opened, open } = gate();
        c.fake.nextChannelConsumeGate = opened;
        c.fake.fire('close');
        await new Promise((resolve) => setTimeout(resolve, 40));
        expect(c.con).to.not.eq(first);

        c.unsubscribe(OrderPlaced as any);
        open();
        await tick();

        expect(c.con.consumers.size, 'consumers left on the broker').to.eq(0);
      });

      it('gives a delivery of a channel subscribed by name back to the queue', async () => {
        const c = await connected();
        const handler = sinon.stub().resolves();
        await c.subscribe('/queue/work', handler);

        c.unsubscribe('/queue/work');
        deliver(c.con, '/queue/work', jobMessage());
        await tick();

        expect(handler.called).to.be.false;
        expect(c.con.acked.length).to.eq(0);
        expect(c.con.nacked.map((n) => n.requeue)).to.deep.eq([true]);
      });

      it('cancels every consumer of a class whose first channel was still starting', async () => {
        const c = await connected();
        sinon.stub(c, 'getChannelForMessage').returns(['/queue/a', '/queue/b']);
        const { opened, open } = gate();
        c.con.consumeGate = opened;
        const subscribed = c.subscribe(OrderPlaced as any, sinon.stub().resolves());
        await tick();

        c.unsubscribe(OrderPlaced as any);
        open();
        await subscribed;
        await tick();

        expect(c.con.consumersByTag.size, 'consumers left on the broker').to.eq(0);
      });

      it('keeps the consumer of a new subscription when the old one gets a message', async () => {
        const c = await connected();
        await c.subscribe(OrderPlaced as any, sinon.stub().resolves(), 'billing', true);
        const toOldConsumer = c.con.consumers.get('billing')!;
        const handler = sinon.stub().resolves();

        c.unsubscribe(OrderPlaced as any);
        const subscribed = c.subscribe(OrderPlaced as any, handler, 'billing', true);
        toOldConsumer({ content: Buffer.from(JSON.stringify(qMessage())), properties: { headers: {} }, fields: {} });
        await subscribed;
        await tick();

        expect(c.con.nacked.map((n) => n.requeue)).to.deep.eq([true]);
        expect(c.con.consumersByTag.size).to.eq(1);
        deliver(c.con, 'billing', qMessage());
        await tick();
        expect(handler.calledOnce).to.be.true;
      });
    });

    describe('a consumer that cannot be started', () => {
      class OrderPlaced {}
      class InvoicePaid {}
      const work = { reconnectDelay: 10 };

      it('is not stored, so the next reconnect succeeds and the subscribe can be repeated', async () => {
        const c = await connected(work);
        c.con.failAssertTimes = 1;
        await expect(c.subscribe('/queue/work', sinon.stub().resolves())).to.be.rejectedWith(/assert failed/);
        expect(c.stored).to.deep.eq([]);

        c.fake.nextChannelFailAsserts = 1;
        c.fake.fire('close');
        await new Promise((resolve) => setTimeout(resolve, 15));
        expect(c.IsConnected).to.be.true;

        c.con.failAssertTimes = 0;
        await c.subscribe('/queue/work', sinon.stub().resolves());
        expect(c.con.consumersByTag.size).to.eq(1);
      });

      it('leaves no consumer on the other channels of the class', async () => {
        const c = await connected(work);
        sinon.stub(c, 'getChannelForMessage').returns(['/queue/a', '/queue/b']);
        c.con.failAssertTimes = 1;

        await expect(c.subscribe(OrderPlaced as any, sinon.stub().resolves())).to.be.rejectedWith(/assert failed/);
        await tick();

        expect(c.stored).to.deep.eq([]);
        expect(c.con.consumersByTag.size).to.eq(0);
      });

      it('keeps the other subscriptions of the topic', async () => {
        const c = await connected(work);
        await c.subscribe('/topic/orders', sinon.stub().resolves(), 'ledger');
        c.con.failAssertTimes = 1;

        await expect(c.subscribe('/topic/orders', sinon.stub().resolves(), 'receipts')).to.be.rejectedWith(/assert failed/);

        expect(c.stored.map((x) => x.key)).to.deep.eq(['/topic/orders#ledger']);
      });

      it('rejects the subscribe of a second class that joined it meanwhile', async () => {
        const c = await connected(work);
        c.con.failAssertTimes = 1;
        const outcomes = await Promise.allSettled([c.subscribe(OrderPlaced as any, sinon.stub().resolves()), c.subscribe(InvoicePaid as any, sinon.stub().resolves())]);

        expect(outcomes.map((o) => o.status)).to.deep.eq(['rejected', 'rejected']);
        expect(c.stored).to.deep.eq([]);
      });
    });

    describe('subscribe without a connection', () => {
      class OrderPlaced {}

      it('starts the consumer with the next connect', async () => {
        const c = await connected({ reconnectDelay: 10 });
        const handler = sinon.stub().resolves();
        c.fake.fire('close');
        await c.subscribe('/queue/work', handler);

        await new Promise((resolve) => setTimeout(resolve, 40));
        deliver(c.con, '/queue/work', jobMessage());
        await tick();

        expect(c.con.consumersByTag.size).to.eq(1);
        expect(handler.calledOnce).to.be.true;
      });

      it('starts one consumer when it runs while a reconnect starts the others', async () => {
        const c = await connected({ reconnectDelay: 10 });
        await c.subscribe('/queue/work', sinon.stub().resolves());
        let open!: () => void;
        c.fake.nextChannelConsumeGate = new Promise<void>((resolve) => (open = resolve));
        c.fake.fire('close');
        await new Promise((resolve) => setTimeout(resolve, 40));

        const subscribed = c.subscribe(OrderPlaced as any, sinon.stub().resolves(), 'billing', true);
        open();
        await subscribed;
        await tick();
        expect([...c.con.consumersByTag.values()].map((x) => x.queue)).to.deep.eq(['/queue/work', 'billing']);

        c.unsubscribe(OrderPlaced as any);
        await tick();
        expect([...c.con.consumersByTag.values()].map((x) => x.queue)).to.deep.eq(['/queue/work']);
      });

      it('is refused after dispose', async () => {
        const c = await connected();
        await c.dispose();
        await expect(c.subscribe('/queue/work', sinon.stub().resolves())).to.be.rejectedWith(/is disposed/);
      });
    });

    it('refuses a durable topic subscription without an id, and still reconnects after a dropped connection', async () => {
      const c = await connected({ reconnectDelay: 10 });
      await expect(c.subscribe('/topic/default', sinon.stub().resolves(), undefined, true)).to.be.rejectedWith(InvalidArgument, /subscriptionId cannot be empty/);

      c.fake.fire('close');
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(c.IsConnected).to.be.true;
    });

    it('accepts a durable subscription without an id on a queue channel', async () => {
      const c = await connected();
      await c.subscribe('/queue/work', sinon.stub().resolves(), undefined, true);
      expect(c.con.consumers.has('/queue/work')).to.be.true;
    });

    it('acks a delivery on the channel it came from after a reconnect', async () => {
      let finish!: () => void;
      const c = await connected({ reconnectDelay: 10 });
      await c.subscribe('/queue/work', () => new Promise<void>((r) => (finish = r)));
      const first = c.con;
      deliver(first, '/queue/work', jobMessage());

      c.fake.fire('close');
      await new Promise((r) => setTimeout(r, 40));
      finish();
      await tick();

      expect(first.acked.length).to.eq(1);
      expect(c.con.acked.length).to.eq(0);
    });

    describe('a second handler for one class or channel', () => {
      const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

      it('subscribes the same handler once, however often it is passed', async () => {
        const c = await connected();
        const handler = sinon.stub().resolves();
        await c.subscribe('/queue/dup', handler);
        await c.subscribe('/queue/dup', handler);

        expect(c.con.consumers.size).to.eq(1);
        deliver(c.con, '/queue/dup', jobMessage());
        await settle();
        expect(handler.calledOnce).to.be.true;
      });

      it('refuses a second, different handler for a channel, and keeps the first one', async () => {
        const c = await connected();
        const first = sinon.stub().resolves();
        const second = sinon.stub().resolves();
        await c.subscribe('/queue/dup', first);
        await expect(c.subscribe('/queue/dup', second)).to.be.rejectedWith(InvalidArgument, /already has a handler/);

        expect(c.con.consumers.size).to.eq(1);
        deliver(c.con, '/queue/dup', jobMessage());
        await settle();
        expect(first.calledOnce).to.be.true;
        expect(second.called).to.be.false;
      });

      it('refuses a second, different handler for a message class, and keeps the first one', async () => {
        class EventA {}
        const c = await connected();
        const first = sinon.stub().resolves();
        const second = sinon.stub().resolves();
        await c.subscribe(EventA as any, first);
        await c.subscribe(EventA as any, first);
        await expect(c.subscribe(EventA as any, second)).to.be.rejectedWith(InvalidArgument, /already has a handler/);

        expect(c.con.consumers.size).to.eq(1);
        deliver(c.con, [...c.con.consumers.keys()][0], qMessage());
        await settle();
        expect(first.calledOnce).to.be.true;
        expect(second.called).to.be.false;
      });

      it('keeps one consumer on a queue, and refuses a second handler under another subscription id', async () => {
        const c = await connected();
        await c.subscribe('/queue/work', sinon.stub().resolves(), 'sub-a');
        await expect(c.subscribe('/queue/work', sinon.stub().resolves(), 'sub-b')).to.be.rejectedWith(InvalidArgument, /one subscriptionId per handler/);

        expect(c.con.consumers.size).to.eq(1);
      });

      it('gives each subscription id on a topic its own consumer, and refuses another handler under one id', async () => {
        const c = await connected();
        await c.subscribe('/topic/orders', sinon.stub().resolves(), 'ledger');
        await c.subscribe('/topic/orders', sinon.stub().resolves(), 'receipts');
        await expect(c.subscribe('/topic/orders', sinon.stub().resolves(), 'ledger')).to.be.rejectedWith(InvalidArgument, /already has a handler/);

        expect(c.con.consumers.size).to.eq(2);
      });

      describe('one subscription id on two topics', () => {
        class OrderPlaced {}
        class InvoicePaid {}
        const routed = async (routes: Record<string, string[]>) => {
          const c = await connected();
          sinon.stub(c, 'getChannelForMessage').callsFake((event) => routes[(event as { name: string }).name]);
          return c;
        };

        it('refuses a second class on another topic, and keeps the first subscription', async () => {
          const c = await routed({ OrderPlaced: ['/topic/orders'], InvoicePaid: ['/topic/invoices'] });
          await c.subscribe(OrderPlaced as any, sinon.stub().resolves(), 'billing', true);

          await expect(c.subscribe(InvoicePaid as any, sinon.stub().resolves(), 'billing', true)).to.be.rejectedWith(InvalidArgument, /one subscriptionId per topic/);

          expect(c.stored.map((x) => x.key)).to.deep.eq(['/topic/orders#billing']);
          expect(c.con.binds.map((b) => b.exchange)).to.deep.eq(['/topic/orders']);
        });

        it('refuses a second topic by name', async () => {
          const c = await connected();
          await c.subscribe('/topic/orders', sinon.stub().resolves(), 'billing');
          await expect(c.subscribe('/topic/invoices', sinon.stub().resolves(), 'billing')).to.be.rejectedWith(InvalidArgument, /one subscriptionId per topic/);
        });

        it('refuses a class that shares only one of its topics with the first', async () => {
          const c = await routed({ OrderPlaced: ['/topic/orders', '/topic/audit'], InvoicePaid: ['/topic/audit'] });
          await c.subscribe(OrderPlaced as any, sinon.stub().resolves(), 'billing', true);
          await expect(c.subscribe(InvoicePaid as any, sinon.stub().resolves(), 'billing', true)).to.be.rejectedWith(InvalidArgument, /one subscriptionId per topic/);
        });

        it('accepts classes that are all routed to the same two topics', async () => {
          const both = ['/topic/orders', '/topic/audit'];
          const c = await routed({ OrderPlaced: both, InvoicePaid: both });
          await c.subscribe(OrderPlaced as any, sinon.stub().resolves(), 'billing', true);
          await c.subscribe(InvoicePaid as any, sinon.stub().resolves(), 'billing', true);
          expect(c.stored.map((x) => x.handlers.size)).to.deep.eq([2, 2]);
        });

        it('accepts one id on a topic and on a work queue', async () => {
          const c = await connected();
          await c.subscribe('/queue/work', sinon.stub().resolves(), 'billing');
          await c.subscribe('/topic/orders', sinon.stub().resolves(), 'billing', true);
          expect([...c.con.consumers.keys()]).to.deep.eq(['/queue/work', 'billing']);
        });
      });

      it('refuses a class whose later channel holds another handler, and registers nothing on the earlier one', async () => {
        class TwoQueues {}
        const c = await connected();
        sinon.stub(c as any, 'getChannelForMessage').returns(['/queue/a', '/queue/b']);
        await c.subscribe(TwoQueues as any, sinon.stub().resolves());
        c.unsubscribe('/queue/a');
        await expect(c.subscribe(TwoQueues as any, sinon.stub().resolves())).to.be.rejectedWith(InvalidArgument, /already has a handler/);
        expect(c.stored.map((x) => x.key)).to.deep.eq(['/queue/b']);
      });

      it('runs every handler once after two reconnects, and the same subscribe while disconnected is a no-op', async () => {
        class EventA {}
        const c = await connected({ reconnectDelay: 10 });
        const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          const onClass = sinon.stub().resolves();
          const onQueue = sinon.stub().resolves();
          const onTopic = sinon.stub().resolves();
          const subscribeAll = async () => {
            await c.subscribe(EventA as any, onClass);
            await c.subscribe('/queue/work', onQueue);
            await c.subscribe('/topic/orders', onTopic, 'ledger');
          };
          await subscribeAll();

          c.fake.fire('close');
          await subscribeAll();
          await clock.tickAsync(10);
          await settle();
          expect(c.IsConnected, 'first reconnect').to.be.true;

          c.fake.fire('close');
          await clock.tickAsync(10);
          await settle();
          expect(c.IsConnected, 'second reconnect').to.be.true;

          expect(c.con.consumers.size).to.eq(3);
          for (const queue of c.con.consumers.keys()) {
            deliver(c.con, queue, qMessage());
          }
          await settle();
          expect(onClass.calledOnce).to.be.true;
          expect(onQueue.calledOnce).to.be.true;
          expect(onTopic.calledOnce).to.be.true;
        } finally {
          clock.restore();
        }
      });
    });
  });

  describe('credentials', () => {
    // A url-style host is parsed into an explicit Options.Connect object so credentials ( and every
    // other setting ) are clear fields rather than being buried inside the url string.
    it('applies config login/password when the host url carries no credentials', async () => {
      const c = await connected({ host: 'amqp://broker:5672', login: 'guest', password: 'secret' });

      expect(c.connectUrl, 'url host should be parsed into an options object').to.be.an('object');
      const opts = c.connectUrl as Record<string, any>;
      expect(opts.username).to.eq('guest');
      expect(opts.password).to.eq('secret');
      expect(opts.protocol).to.eq('amqp');
      expect(opts.hostname).to.eq('broker');
      expect(opts.port).to.eq(5672);
    });

    it('keeps credentials embedded in the host url ( they win over config )', async () => {
      const c = await connected({ host: 'amqp://urluser:urlpass@broker:5672', login: 'guest', password: 'secret' });

      const opts = c.connectUrl as Record<string, any>;
      expect(opts.username).to.eq('urluser');
      expect(opts.password).to.eq('urlpass');
    });

    it('url-decodes credentials embedded in the host url', async () => {
      const c = await connected({ host: 'amqp://us%40er:p%40ss@broker', login: 'guest', password: 'secret' });

      const opts = c.connectUrl as Record<string, any>;
      expect(opts.username).to.eq('us@er');
      expect(opts.password).to.eq('p@ss');
    });

    it('preserves the scheme, port and vhost when parsing the host url', async () => {
      const c = await connected({ host: 'amqps://broker:5671/prod', login: 'guest', password: 'secret' });

      const opts = c.connectUrl as Record<string, any>;
      expect(opts.protocol).to.eq('amqps');
      expect(opts.hostname).to.eq('broker');
      expect(opts.port).to.eq(5671);
      expect(opts.vhost).to.eq('prod');
    });

    it('leaves the vhost percent-encoded so amqplib decodes it exactly once', async () => {
      // amqplib unescapes the vhost internally; decoding it here as well would double-decode ( %2f -> / )
      const c = await connected({ host: 'amqp://broker/%2Fshared', login: 'guest', password: 'secret' });

      const opts = c.connectUrl as Record<string, any>;
      expect(opts.vhost).to.eq('%2Fshared');
    });

    it('carries url query tuning params ( eg. heartbeat ) into the connect options', async () => {
      const c = await connected({ host: 'amqp://broker?heartbeat=30', login: 'guest', password: 'secret' });

      const opts = c.connectUrl as Record<string, any>;
      expect(opts.heartbeat).to.eq(30);
    });

    it('carries options.heartbeat into the connect options', async () => {
      const c = await connected({ host: 'broker', options: { heartbeat: 15 } });

      expect((c.connectUrl as Record<string, any>).heartbeat).to.eq(15);
    });

    it('passes discrete login/password as connect options when host is not a url', async () => {
      const c = await connected({ host: 'broker', port: 5672, login: 'guest', password: 'secret' });

      expect(c.connectUrl, 'a non-url host should build an options object').to.be.an('object');
      const opts = c.connectUrl as Record<string, any>;
      expect(opts.username).to.eq('guest');
      expect(opts.password).to.eq('secret');
      expect(opts.hostname).to.eq('broker');
      expect(opts.port).to.eq(5672);
    });
  });

  describe('emit', () => {
    it('publishes a job to the default queue via the confirm channel and resolves on ack', async () => {
      const c = await connected();
      await c.emit(jobMessage({ JobId: 'job-1' } as any));

      const p = c.pub.published.find((x) => x.routingKey === '/queue/default');
      expect(p, 'job published to default queue').to.exist;
      expect(p!.exchange).to.eq('');
      expect(p!.options.persistent).to.eq(true);
      expect(p!.options.contentType).to.eq('application/json');
      expect(p!.options.correlationId).to.eq('job-1');
    });

    it('publishes an event to a fanout exchange', async () => {
      const c = await connected();
      await c.emit(qMessage());

      expect(c.pub.exchanges.find((e) => e.name === '/topic/default' && e.type === 'fanout')).to.exist;
      expect(c.pub.published.find((x) => x.exchange === '/topic/default')).to.exist;
    });

    it('retries emit ( resilience pipeline ) on a transient publish failure', async () => {
      const c = await connected({ retryDelay: 5 });
      c.pub.failPublishTimes = 1; // first publish is nacked, retry should succeed

      await c.emit(jobMessage({ JobId: 'retry-me' } as any));

      const attempts = c.pub.published.filter((p) => p.routingKey === '/queue/default');
      expect(attempts.length, 'publish should have been retried').to.be.greaterThan(1);
    });

    it('buffers emits while disconnected and flushes on reconnect', async () => {
      const c = await connected({ reconnectDelay: 10 });
      c.fake.fire('close');
      expect(c.IsConnected).to.be.false;

      const emitP = c.emit(jobMessage({ JobId: 'buffered' } as any));
      await new Promise((r) => setTimeout(r, 40));
      await emitP;

      expect(c.pub.published.find((x) => x.options.correlationId === 'buffered')).to.exist;
    });
  });

  describe('message ids and headers', () => {
    it('publishes MessageId as the messageId property and x-spinajs-message-id, and Headers as broker headers', async () => {
      const c = await connected();
      await c.emit(jobMessage({ MessageId: 'm-1', Headers: { traceparent: 't-1', 'x-app': 'a' } }));

      const p = c.pub.published.find((x) => x.routingKey === '/queue/default')!;
      const published = p.options as { messageId?: string; headers?: Record<string, unknown> };
      expect(published.messageId).to.eq('m-1');
      expect(published.headers).to.deep.eq({ traceparent: 't-1', 'x-app': 'a', 'x-spinajs-message-id': 'm-1' });
    });

    it("does not publish the transport's own headers from Headers, so a re-emitted message starts fresh", async () => {
      const c = await connected();
      await c.emit(jobMessage({ MessageId: 'm-1', Headers: { 'x-retry-count': '3', 'x-error': 'old', 'x-original-destination': '/queue/a', 'x-app': 'a' } }));

      const p = c.pub.published.find((x) => x.routingKey === '/queue/default')!;
      expect((p.options as { headers?: Record<string, unknown> }).headers).to.deep.eq({ 'x-app': 'a', 'x-spinajs-message-id': 'm-1' });
    });

    it('fills MessageId and the standard headers from the delivery, leaving broker-owned headers out', async () => {
      const c = await connected();
      const received: IQueueMessage[] = [];
      await c.subscribe('/queue/work', async (m) => void received.push(m));

      const onMsg = c.con.consumers.get('/queue/work')!;
      const headers = { 'x-retry-count': 2, 'x-death': [{ count: 1 }], 'x-spinajs-message-id': 'm-2' };
      onMsg({ content: Buffer.from(JSON.stringify({ ...jobMessage(), Headers: { 'x-app': 'a' } })), properties: { headers, messageId: 'm-2' }, fields: {} });
      await tick();

      expect(received[0].MessageId).to.eq('m-2');
      expect(received[0].Headers).to.deep.eq({ 'x-app': 'a', 'x-spinajs-message-id': 'm-2', 'x-retry-count': '2' });
    });

    it('keeps the messageId property on a retry copy', async () => {
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));

      const onMsg = c.con.consumers.get('/queue/job')!;
      onMsg({ content: Buffer.from(JSON.stringify(jobMessage({ RetryCount: 3, MessageId: 'm-3' } as any))), properties: { headers: { 'x-spinajs-message-id': 'm-3' }, messageId: 'm-3' }, fields: {} });
      await tick();

      const sent = c.pub.published.find((s) => s.routingKey === '/queue/job.retry.100')!;
      const retry = sent.options as { messageId?: string; headers: Record<string, unknown> };
      expect(retry.messageId).to.eq('m-3');
      expect(retry.headers['x-spinajs-message-id']).to.eq('m-3');
    });
  });

  describe('consume ack / retry / dead-letter', () => {
    it('acks a successfully processed message', async () => {
      const c = await connected();
      await c.subscribe('/queue/work', sinon.stub().resolves());
      deliver(c.con, '/queue/work', jobMessage());
      await tick();
      expect(c.con.acked.length).to.eq(1);
    });

    it('retries a failed job into a TTL retry queue that dead-letters back to the source', async () => {
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));

      deliver(c.con, '/queue/job', jobMessage({ RetryCount: 3 } as any)); // attempt 0 -> retry 1, delay 100
      await tick();

      const retryQ = '/queue/job.retry.100';
      const asserted = c.con.asserts.find((a) => a.name === retryQ);
      expect(asserted, 'retry queue asserted').to.exist;
      expect(asserted!.opts.arguments['x-message-ttl']).to.eq(100);
      expect(asserted!.opts.arguments['x-dead-letter-routing-key']).to.eq('/queue/job');

      const sent = c.pub.published.find((s) => s.exchange === '' && s.routingKey === retryQ);
      expect(sent, 'message sent to retry queue').to.exist;
      expect(sent!.options.headers['x-retry-count']).to.eq('1');
      expect(c.con.acked.length).to.eq(1); // original acked
    });

    it('does not ack a failed job when the broker rejects its retry copy', async () => {
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));
      c.pub.failPublishTimes = 1;
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        deliver(c.con, '/queue/job', jobMessage({ RetryCount: 3 } as any));
        await clock.tickAsync(1000);

        expect(c.con.acked.length).to.eq(0);
        expect(c.con.nacked.length).to.eq(1);
      } finally {
        clock.restore();
      }
    });

    it('retries up to the routing maxRetries when the job carries no RetryCount, then dead-letters', async () => {
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/queue/retry-src', sinon.stub().rejects(new Error('boom')));

      deliver(c.con, '/queue/retry-src', jobMessage({ Name: 'RetryRoutedJob' }));
      await tick();

      const retry = c.pub.published.find((s) => s.exchange === '' && s.routingKey === '/queue/retry-src.retry.100');
      expect(retry, 'first failure is retried').to.exist;
      expect(retry!.options.headers['x-retry-count']).to.eq('1');
      expect(c.pub.published.some((s) => s.routingKey === '/queue/retry-dlq')).to.be.false;

      deliver(c.con, '/queue/retry-src', jobMessage({ Name: 'RetryRoutedJob' }), { 'x-retry-count': '1' });
      await tick();

      expect(c.pub.published.some((s) => s.routingKey === '/queue/retry-dlq'), 'second failure dead-letters').to.be.true;
    });

    it('dead-letters a PermanentJobFailure at once, with retries left', async () => {
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/queue/retry-src', sinon.stub().rejects(new PermanentJobFailure('access_denied', 'job RetryRoutedJob needs invoice:send on invoice')));

      deliver(c.con, '/queue/retry-src', jobMessage({ Name: 'RetryRoutedJob', RetryCount: 3 } as any));
      await tick();

      expect(c.pub.published.some((s) => s.routingKey.startsWith('/queue/retry-src.retry')), 'never retried').to.be.false;
      expect(c.pub.published.some((s) => s.routingKey === '/queue/retry-dlq'), 'dead-lettered').to.be.true;
    });

    it('prefers an explicit RetryCount on the job over the routing default', async () => {
      const c = await connected();
      await c.subscribe('/queue/retry-src', sinon.stub().rejects(new Error('boom')));

      deliver(c.con, '/queue/retry-src', jobMessage({ Name: 'RetryRoutedJob', RetryCount: 0 } as any));
      await tick();

      expect(c.pub.published.some((s) => s.routingKey.startsWith('/queue/retry-src.retry'))).to.be.false;
      expect(c.pub.published.some((s) => s.routingKey === '/queue/retry-dlq')).to.be.true;
    });

    it('dead-letters a job once retries are exhausted', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));

      deliver(c.con, '/queue/job', jobMessage({ RetryCount: 2 } as any), { 'x-retry-count': '2' });
      await tick();

      const dl = c.pub.published.find((s) => s.routingKey === '/queue/dlq');
      expect(dl, 'sent to dead-letter queue').to.exist;
      expect(dl!.options.headers['x-error']).to.contain('boom');
      expect(c.con.acked.length).to.eq(1);
      expect(c.pub.published.some((s) => s.routingKey.startsWith('/queue/job.retry'))).to.be.false;
    });

    it('drops ( acks ) a job with no dead-letter queue once exhausted', async () => {
      const c = await connected();
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));

      deliver(c.con, '/queue/job', jobMessage({ RetryCount: 0 } as any));
      await tick();

      expect(c.con.acked.length).to.eq(1);
      expect(c.con.sent.length).to.eq(0);
      expect(c.con.nacked.length).to.eq(0);
    });

    it('drops ( acks ) a failed EVENT without retry', async () => {
      const c = await connected();
      await c.subscribe('/topic/default', sinon.stub().rejects(new Error('boom')), 'sub-1', true);

      // durable topic subscription consumes from the subscriptionId queue
      const q = [...c.con.consumers.keys()][0];
      deliver(c.con, q, qMessage());
      await tick();

      expect(c.con.acked.length).to.eq(1);
      expect(c.con.sent.length).to.eq(0);
    });

    it('dead-letters an unparseable message instead of leaving it unacked', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/work', sinon.stub().resolves());

      deliver(c.con, '/queue/work', 'not-json{');
      await tick();

      expect(c.pub.published.find((s) => s.routingKey === '/queue/dlq')).to.exist;
      expect(c.con.acked.length).to.eq(1);
    });
  });

  describe('delivery decision', () => {
    const RETRIED = { RetriedEvent: { maxRetries: 1, onEventFailure: 'retry', backoff: { kind: 'fixed', delayMs: 500 } } };

    it('retries a failed event into the failing subscriber queue only, when its route says onEventFailure retry', async () => {
      await useRouting(RETRIED);
      const c = await connected();
      await c.subscribe('/topic/default', sinon.stub().rejects(new Error('a fails')), 'sub-a');
      deliver(c.con, 'sub-a', qMessage({ Name: 'RetriedEvent', MessageId: 'm-1' }));
      await tick();

      const retry = c.con.asserts.find((a) => a.name === 'sub-a.retry.500');
      expect(retry?.opts).to.deep.equal({ durable: true, arguments: { 'x-message-ttl': 500, 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': 'sub-a', 'x-expires': 60_000 } });
      const copy: Options.Publish | undefined = c.pub.published.find((p) => p.routingKey === 'sub-a.retry.500')?.options;
      expect(copy?.persistent).to.equal(false);
      expect(copy?.headers).to.include({ 'x-retry-count': '1', 'x-error': 'a fails', 'x-spinajs-message-id': 'm-1' });
      expect(c.con.acked).to.have.length(1);
    });

    it('declares an expiring retry queue again before every publish, and a durable one once', async () => {
      await useRouting(RETRIED);
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/topic/default', sinon.stub().rejects(new Error('a fails')), 'sub-a');
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));
      for (let i = 0; i < 2; i++) {
        deliver(c.con, 'sub-a', qMessage({ Name: 'RetriedEvent', MessageId: `e-${i}` }));
        deliver(c.con, '/queue/job', failingJob({ RetryCount: 3, MessageId: `j-${i}` }));
        await tick();
      }
      expect(c.con.asserts.filter((a) => a.name === 'sub-a.retry.500')).to.have.length(2);
      expect(c.con.asserts.filter((a) => a.name === '/queue/job.retry.100')).to.have.length(1);
    });

    it('rounds a forced delay up to a bucket and names the retry queue of a server-named queue outside amq.*', async () => {
      expect([1, 250, 251, 1000, 30_000].map(forcedDelayBucket)).to.deep.equal([250, 250, 500, 1000, 32_000]);

      const c = await connected();
      await c.subscribe('/topic/default', sinon.stub().rejects(queueRedelivery(300, new Error('claim failed'))));
      const queue = [...c.con.consumers.keys()][0];
      deliver(c.con, queue, qMessage({ MessageId: 'm-2' }));
      await tick();
      expect(queue.startsWith('amq.')).to.equal(true);
      expect(c.con.asserts.map((a) => a.name)).to.include(`spinajs.${queue}.retry.500`);
      expect(c.con.acked).to.have.length(1);
    });

    it('dead-letters a NonRetryableError at once with x-original-destination', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/work', sinon.stub().rejects(Object.assign(new Error('no'), { name: 'NonRetryableError' })));
      deliver(c.con, '/queue/work', failingJob({ RetryCount: 5 }));
      await tick();
      const dead: Options.Publish | undefined = c.pub.published.find((p) => p.routingKey === '/queue/dlq')?.options;
      expect(dead?.headers).to.include({ 'x-error': 'no', 'x-retry-count': '0', 'x-original-destination': '/queue/work' });
      expect(c.pub.published.some((p) => p.routingKey.startsWith('/queue/work.retry'))).to.equal(false);
    });

    it('keeps the tenant and trace headers on the retry copy and on the dead letter', async () => {
      const c = await connected({ retryDelay: 100, defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));
      const body = failingJob({ RetryCount: 1, Headers: { 'x-spinajs-tenant': 'acme' } });
      const bodyOf = (p: { content: Buffer } | undefined): IQueueMessage => JSON.parse(p?.content.toString() ?? '{}') as IQueueMessage;
      const frame = { 'x-spinajs-tenant': 'acme', traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01', tracestate: 'vendor=1' };
      deliver(c.con, '/queue/job', body, frame);
      await tick();
      const retry = c.pub.published.find((p) => p.routingKey === '/queue/job.retry.100');
      const retryOptions: Options.Publish | undefined = retry?.options;
      expect(retryOptions?.headers).to.include({ ...frame, 'x-retry-count': '1' });
      expect(bodyOf(retry).Headers).to.include({ 'x-spinajs-tenant': 'acme' });

      deliver(c.con, '/queue/job', body, retryOptions?.headers);
      await tick();
      const dead = c.pub.published.find((p) => p.routingKey === '/queue/dlq');
      const deadOptions: Options.Publish | undefined = dead?.options;
      expect(deadOptions?.headers).to.include({ ...frame, 'x-retry-count': '1' });
      expect(bodyOf(dead).Headers).to.include({ 'x-spinajs-tenant': 'acme' });
    });

    it('leaves a crashed delivery unsettled', async () => {
      const c = await connected();
      await c.subscribe('/queue/work', sinon.stub().rejects(Object.assign(new Error('dead'), { crash: true })));
      deliver(c.con, '/queue/work', failingJob({ RetryCount: 3 }));
      await tick();
      expect(c.con.acked).to.have.length(0);
      expect(c.con.nacked).to.have.length(0);
      expect(c.pub.published).to.have.length(0);
    });

    it('requeues, never drops, a delivery whose retry copy the broker refused', async () => {
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));
      await c.subscribe('/topic/default', sinon.stub().rejects(queueRedelivery(300, new Error('claim failed'))), 'sub-a');
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        c.pub.failPublishTimes = 2;
        deliver(c.con, '/queue/job', failingJob({ RetryCount: 3 }));
        deliver(c.con, 'sub-a', qMessage());
        await clock.tickAsync(0);
        expect(c.con.nacked, 'held before the requeue').to.have.length(0);
        await clock.tickAsync(1000);

        expect(c.con.acked).to.have.length(0);
        expect(c.con.nacked.map((n) => n.requeue)).to.deep.equal([true, true]);
      } finally {
        clock.restore();
      }
    });

    it('writes x-forced-count, one above the received count, on a forced retry copy', async () => {
      const c = await connected();
      await c.subscribe('/topic/default', sinon.stub().rejects(queueRedelivery(4000, new Error('claim failed'))), 'sub-a');
      deliver(c.con, 'sub-a', qMessage({ MessageId: 'm-4' }), { 'x-forced-count': '2' });
      await tick();

      const copy: Options.Publish | undefined = c.pub.published.find((p) => p.routingKey === 'sub-a.retry.4000')?.options;
      expect(copy?.headers).to.include({ 'x-forced-count': '3', 'x-retry-count': '0', 'x-spinajs-message-id': 'm-4' });
      expect(c.con.acked).to.have.length(1);
    });

    it("retries a handler's own RedeliverLater with its exact delay and counts it, then dead-letters it", async () => {
      await useRouting({ TestEvent: { maxRetries: 1 } });
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/topic/default', sinon.stub().rejects(new RedeliverLater(300)), 'sub-a');
      deliver(c.con, 'sub-a', qMessage({ MessageId: 'm-3' }));
      await tick();
      const copy: Options.Publish | undefined = c.pub.published.find((p) => p.routingKey === 'sub-a.retry.300')?.options;
      expect(copy?.headers).to.include({ 'x-retry-count': '1' });

      deliver(c.con, 'sub-a', qMessage({ MessageId: 'm-3' }), copy?.headers);
      await tick();
      const dead: Options.Publish | undefined = c.pub.published.find((p) => p.routingKey === '/queue/dlq')?.options;
      expect(dead?.headers).to.include({ 'x-retry-count': '1', 'x-original-destination': '/topic/default' });
      expect(c.con.acked).to.have.length(2);
    });

    it('decides a job consumed from a topic as an event: dropped, not retried', async () => {
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/topic/default', sinon.stub().rejects(new Error('boom')), 'sub-a');
      deliver(c.con, 'sub-a', failingJob({ RetryCount: 3 }));
      await tick();
      expect(c.con.acked).to.have.length(1);
      expect(c.pub.published.some((p) => p.routingKey.includes('.retry.'))).to.equal(false);
    });

    describe('a retry copy the broker refused', () => {
      let clock: sinon.SinonFakeTimers | undefined;

      afterEach(() => {
        clock?.restore();
        clock = undefined;
      });

      const settle = () => clock!.tickAsync(0);
      const retryCopies = (c: TestableAmqpClient) => c.pub.published.filter((p) => p.routingKey === '/queue/job.retry.100');

      it('holds the delivery 1 s, 2 s, 4 s ... at most 60 s before each requeue, runs the handler once in all and never acks it', async () => {
        const c = await connected({ retryDelay: 100 });
        const handler = sinon.stub().rejects(new Error('boom'));
        await c.subscribe('/queue/job', handler);
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.pub.failPublishTimes = 1_000;

        const waits = [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000];
        for (const [round, wait] of waits.entries()) {
          deliver(c.con, '/queue/job', failingJob({ RetryCount: 3, MessageId: 'm-r' }), { 'x-spinajs-message-id': 'm-r' });
          await settle();
          expect(handler.callCount, 'a redelivery replays the refused decision').to.equal(1);
          await clock.tickAsync(wait - 1);
          expect(c.con.nacked).to.have.length(round);
          await clock.tickAsync(1);
          expect(c.con.nacked).to.have.length(round + 1);
        }
        expect(c.con.nacked.map((n) => n.requeue)).to.deep.equal(waits.map(() => true));
        expect(c.con.acked).to.have.length(0);
        expect(retryCopies(c)).to.have.length(waits.length);
      });

      it('retries the redelivery of a refused copy with the stored decision, without running the handler again', async () => {
        const c = await connected({ retryDelay: 100 });
        const handler = sinon.stub().rejects(new Error('boom'));
        await c.subscribe('/queue/job', handler);
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const id = { 'x-spinajs-message-id': 'm-r' };

        c.pub.failPublishTimes = 1;
        deliver(c.con, '/queue/job', failingJob({ RetryCount: 3, MessageId: 'm-r' }), id);
        await settle();
        await clock.tickAsync(1000);
        expect(c.con.nacked).to.have.length(1);

        deliver(c.con, '/queue/job', failingJob({ RetryCount: 3, MessageId: 'm-r' }), id);
        await settle();
        expect(handler.callCount).to.equal(1);
        expect(retryCopies(c)).to.have.length(2);
        const accepted: Options.Publish | undefined = retryCopies(c)[1]?.options;
        expect(accepted?.headers).to.include({ 'x-retry-count': '1', 'x-error': 'boom' });
        expect(c.con.acked).to.have.length(1);
      });

      it('starts again at 1 s once a retry copy of the delivery was accepted', async () => {
        const c = await connected({ retryDelay: 100 });
        await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const job = () => failingJob({ RetryCount: 3, MessageId: 'm-r' });
        const id = { 'x-spinajs-message-id': 'm-r' };

        c.pub.failPublishTimes = 1;
        deliver(c.con, '/queue/job', job(), id);
        await settle();
        await clock.tickAsync(1000);
        expect(c.con.nacked).to.have.length(1);

        deliver(c.con, '/queue/job', job(), id);
        await settle();
        expect(c.con.acked).to.have.length(1);

        c.pub.failPublishTimes = 1;
        deliver(c.con, '/queue/job', job(), id);
        await settle();
        await clock.tickAsync(999);
        expect(c.con.nacked).to.have.length(1);
        await clock.tickAsync(1);
        expect(c.con.nacked).to.have.length(2);
      });
    });

    describe('a dead letter the broker refused', () => {
      const NON_RETRYABLE = () => Object.assign(new Error('no'), { name: 'NonRetryableError' });
      const ID = { 'x-spinajs-message-id': 'm-dl' };
      let clock: sinon.SinonFakeTimers | undefined;

      afterEach(() => {
        clock?.restore();
        clock = undefined;
      });

      const settle = () => clock!.tickAsync(0);
      const toDlq = (c: TestableAmqpClient) => c.pub.published.filter((p) => p.routingKey === '/queue/dlq');

      it('holds the delivery, requeues it after a delay, and dead-letters the redelivery without running the handler again', async () => {
        const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
        const handler = sinon.stub().rejects(NON_RETRYABLE());
        await c.subscribe('/queue/work', handler);
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.pub.failPublishTimes = 1;

        deliver(c.con, '/queue/work', failingJob({ RetryCount: 5, MessageId: 'm-dl' }), ID);
        await settle();
        expect(toDlq(c)).to.have.length(1);
        await clock.tickAsync(999);
        expect(c.con.nacked).to.have.length(0);
        expect(c.con.acked).to.have.length(0);
        await clock.tickAsync(1);
        expect(c.con.nacked.map((n) => n.requeue)).to.deep.equal([true]);

        deliver(c.con, '/queue/work', failingJob({ RetryCount: 5, MessageId: 'm-dl' }), ID);
        await settle();
        expect(handler.callCount).to.equal(1);
        expect(toDlq(c)).to.have.length(2);
        const dead: Options.Publish | undefined = toDlq(c)[1]?.options;
        expect(dead?.headers).to.include({ 'x-error': 'no', 'x-original-destination': '/queue/work' });
        expect(c.con.acked).to.have.length(1);

        // once written, the same id is an ordinary delivery again
        deliver(c.con, '/queue/work', failingJob({ RetryCount: 5, MessageId: 'm-dl' }), ID);
        await settle();
        expect(handler.callCount).to.equal(2);
      });

      it('keeps a delivery whose dead letter is always refused, requeueing it after 1 s, 2 s, 4 s ... at most 60 s, and never acking it', async () => {
        const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
        await c.subscribe('/queue/work', sinon.stub().rejects(NON_RETRYABLE()));
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.pub.failPublishTimes = 1_000;

        const waits = [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000];
        for (const [round, wait] of waits.entries()) {
          deliver(c.con, '/queue/work', failingJob({ RetryCount: 5, MessageId: 'm-dl' }), ID);
          await settle();
          await clock.tickAsync(wait - 1);
          expect(c.con.nacked).to.have.length(round);
          await clock.tickAsync(1);
          expect(c.con.nacked).to.have.length(round + 1);
        }
        expect(c.con.nacked.map((n) => n.requeue)).to.deep.equal(waits.map(() => true));
        expect(c.con.acked).to.have.length(0);
        expect(toDlq(c)).to.have.length(waits.length);
      });

      it('dead-letters a refused copy again only on its own queue: another subscription of the same event runs its handler', async () => {
        await useRouting({ RetriedEvent: { maxRetries: 0, onEventFailure: 'retry' } });
        const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
        const b = sinon.stub().resolves();
        await c.subscribe('/topic/default', sinon.stub().rejects(new Error('a fails')), 'sub-a');
        await c.subscribe('/topic/default', b, 'sub-b');
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.pub.failPublishTimes = 1;
        const ev = qMessage({ Name: 'RetriedEvent', MessageId: 'm-fan' });
        deliver(c.con, 'sub-a', ev, { 'x-spinajs-message-id': 'm-fan' });
        await settle();
        deliver(c.con, 'sub-b', ev, { 'x-spinajs-message-id': 'm-fan' });
        await settle();
        expect(b.callCount).to.equal(1);
        expect(toDlq(c)).to.have.length(1);
      });

      it('dead-letters the redelivery of a refused copy on a topic subscription without running its handler', async () => {
        await useRouting({ RetriedEvent: { maxRetries: 0, onEventFailure: 'retry' } });
        const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
        const a = sinon.stub().rejects(new Error('a fails'));
        await c.subscribe('/topic/default', a, 'sub-a');
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.pub.failPublishTimes = 1;
        const ev = qMessage({ Name: 'RetriedEvent', MessageId: 'm-t' });
        deliver(c.con, 'sub-a', ev, { 'x-spinajs-message-id': 'm-t' });
        await settle();
        await clock.tickAsync(1000);
        deliver(c.con, 'sub-a', ev, { 'x-spinajs-message-id': 'm-t' });
        await settle();
        expect(a.callCount).to.equal(1);
        expect(toDlq(c)).to.have.length(2);
      });

      it('forgets a refused dead letter whose delivery does not come back within 60 s of its requeue', async () => {
        const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
        const handler = sinon.stub().rejects(NON_RETRYABLE());
        await c.subscribe('/queue/work', handler);
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.pub.failPublishTimes = 1;

        deliver(c.con, '/queue/work', failingJob({ RetryCount: 5, MessageId: 'm-dl' }), ID);
        await settle();
        await clock.tickAsync(1000 + 60_000);
        deliver(c.con, '/queue/work', failingJob({ RetryCount: 5, MessageId: 'm-dl' }), ID);
        await settle();
        expect(handler.callCount).to.equal(2);
      });

      it('holds a body that cannot be parsed 1 s, then 2 s, and dead-letters it once the broker accepts the copy', async () => {
        const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
        await c.subscribe('/queue/work', sinon.stub().resolves());
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.pub.failPublishTimes = 2;
        const garbage = () => deliver(c.con, '/queue/work', '{not json', ID);

        for (const [round, wait] of [1000, 2000].entries()) {
          garbage();
          await settle();
          await clock.tickAsync(wait - 1);
          expect(c.con.nacked).to.have.length(round);
          await clock.tickAsync(1);
          expect(c.con.nacked).to.have.length(round + 1);
        }

        garbage();
        await settle();
        expect(c.con.acked).to.have.length(1);
        const dead: Options.Publish | undefined = toDlq(c)[2]?.options;
        expect(dead?.headers).to.include({ 'x-original-destination': '/queue/work' });
        expect(dead?.headers).to.have.property('x-error').that.matches(/^unparseable message body/);
      });

      it('requeues nothing after dispose: the closed channel hands the delivery back', async () => {
        const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
        await c.subscribe('/queue/work', sinon.stub().rejects(NON_RETRYABLE()));
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.pub.failPublishTimes = 1;
        const consume = c.con;

        deliver(consume, '/queue/work', failingJob({ RetryCount: 5, MessageId: 'm-dl' }), ID);
        await settle();
        await c.dispose();
        await clock.tickAsync(60_000);
        expect(consume.nacked).to.have.length(0);
        expect(consume.acked).to.have.length(0);
      });

      it('leaves no timer behind when the limit of dispose() ends while a copy waits for its confirm', async () => {
        const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
        await c.subscribe('/queue/work', sinon.stub().rejects(NON_RETRYABLE()));
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.pub.unconfirmed = [];
        const consume = c.con;

        deliver(consume, '/queue/work', failingJob({ RetryCount: 5, MessageId: 'm-dl' }), ID);
        await settle();
        expect(c.pub.unconfirmed).to.have.length(1);
        const disposed = c.dispose();
        await clock.tickAsync(10_000);
        await disposed;
        expect(clock.countTimers()).to.equal(0);
        expect(consume.nacked).to.have.length(0);
        expect(consume.acked).to.have.length(0);
      });
    });

    it('declares RedeliversFailedEvents', async () => {
      expect((await connected()).RedeliversFailedEvents).to.equal(true);
    });
  });
});

interface FakeDelivery {
  content: Buffer;
  properties: { headers: Record<string, unknown>; messageId?: string; priority?: number };
  fields: Record<string, never>;
}

function fakeBrokerHarness(c: TestableAmqpClient): TransportHarness {
  let now = 0;
  const pending: { queue: string; msg: FakeDelivery; at: number }[] = [];
  const delivered: { queue: string; msg: FakeDelivery }[] = [];

  const argumentsOf = (queue: string): Record<string, unknown> => {
    const opts: Options.AssertQueue | undefined = c.con.asserts.filter((a) => a.name === queue).pop()?.opts;
    const args: Record<string, unknown> = opts?.arguments ?? {};
    return args;
  };

  const route = (exchange: string, key: string, content: Buffer, options: Options.Publish) => {
    const headers: Record<string, unknown> = options.headers ?? {};
    const msg: FakeDelivery = { content, properties: { headers, messageId: options.messageId, priority: options.priority }, fields: {} };
    if (exchange !== '') {
      for (const b of c.con.binds.filter((x) => x.exchange === exchange)) pending.push({ queue: b.queue, msg, at: now });
      return;
    }
    const args = argumentsOf(key);
    const ttl = args['x-message-ttl'];
    const target = args['x-dead-letter-routing-key'];
    pending.push({ queue: typeof target === 'string' ? target : key, msg, at: now + (typeof ttl === 'number' ? ttl : 0) });
  };

  const publish = c.pub.publish.bind(c.pub);
  c.pub.publish = (exchange, routingKey, content, options, cb) => {
    route(exchange, routingKey, content, options);
    return publish(exchange, routingKey, content, options, cb);
  };

  return {
    client: c,
    async deliverAll() {
      const due = pending.filter((p) => p.at <= now);
      for (const d of due) {
        pending.splice(pending.indexOf(d), 1);
        delivered.push(d);
        c.con.consumers.get(d.queue)?.(d.msg);
        await tick();
        await tick();
      }
    },
    async advance(ms) {
      now += ms;
    },
    // what a closed channel does on a broker: every delivery that was neither acked nor nacked goes back to its queue
    async redeliverUnsettled() {
      const settled = new Set<unknown>(c.con.acked);
      for (const n of c.con.nacked) settled.add(n.msg);
      for (const d of delivered.filter((x) => !settled.has(x.msg))) pending.push({ queue: d.queue, msg: d.msg, at: now });
    },
    async deadLetters(channel) {
      return c.pub.published
        .filter((p) => p.exchange === '' && p.routingKey === channel)
        .map((p) => {
          const options: Options.Publish = p.options;
          const headers: Record<string, unknown> = options.headers ?? {};
          return { message: deadLetterBody(p.content.toString()), headers: Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, String(value)])) };
        });
    },
    async injectRaw(channel, body) {
      const msg: FakeDelivery = { content: Buffer.from(body), properties: { headers: {} }, fields: {} };
      pending.push({ queue: channel, msg, at: now });
    },
    async dispose() {
      await c.dispose();
    },
  };
}

describeQueueTransportConformance('amqp (fake broker)', async () => {
  await useRouting(conformanceRouting());
  return fakeBrokerHarness(await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' }));
});
