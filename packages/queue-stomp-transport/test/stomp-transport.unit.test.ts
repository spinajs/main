/* eslint-disable @typescript-eslint/no-explicit-any */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, PerInstanceCheck } from '@spinajs/di';
import { InvalidArgument, UnexpectedServerError } from '@spinajs/exceptions';
import { Event, IQueueConnectionOptions, IQueueJob, IQueueMessage, Job, PermanentJobFailure, QueueEvent, QueueJob, QueueMessageType, queueRedelivery, readQueueHeaders } from '@spinajs/queue';
import { conformanceRouting, deadLetterBody, describeQueueTransportConformance, type TransportHarness } from '@spinajs/queue/testing';
import { DateTime } from 'luxon';
import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import * as sinon from 'sinon';
import { StompQueueClient, type StompQueueSubscription } from '../src/connection.js';
import { describeWebSocketError } from '../src/websocket.js';
import { connectionOptions } from './support/connection.js';

chai.use(chaiAsPromised);

/**
 * Minimal in-memory fake of the parts of `@stomp/stompjs` `Client` that
 * `StompQueueClient` uses. It lets the tests drive the STOMP lifecycle
 * ( connect / error / disconnect / receipt ) deterministically, with no broker.
 */
class FakeStompClient {
  public connected = false;
  public active = false;
  public deactivated = false;

  // lifecycle callbacks set by StompQueueClient
  public onConnect: (frame?: any) => void = () => undefined;
  public onDisconnect: (frame?: any) => void = () => undefined;
  public onStompError: (frame?: any) => void = () => undefined;
  public onWebSocketError: (err?: any) => void = () => undefined;
  public onWebSocketClose: (evt?: any) => void = () => undefined;
  public onUnhandledMessage: (m?: any) => void = () => undefined;
  public beforeConnect: () => void | Promise<void> = () => undefined;
  public debug: (s: string) => void = () => undefined;
  public connectHeaders: any = {};

  // captured interactions
  public published: Array<{ destination: string; body: string; headers: any }> = [];
  public subscriptions: Array<{ destination: string; callback: (m: any) => void; headers: any; id: string; unsubscribe: sinon.SinonStub }> = [];
  public unsubscribed: Array<{ id: string; headers: any }> = [];
  public receiptWatchers = new Map<string, () => void>();

  // when false, broker never confirms publishes ( to test receipt timeout )
  public autoReceipt = true;

  public reconnectDelay: number | undefined;

  constructor(public config: any) {
    // as stompjs copies its config
    const { reconnectDelay }: { reconnectDelay?: number } = config;
    this.reconnectDelay = reconnectDelay;
  }

  public activate() {
    this.active = true;
    // connection is driven explicitly from tests via simulateConnect()
  }

  public unsubscribe(id: string, headers?: any) {
    if (!this.connected) {
      // stompjs dereferences its undefined STOMP handler while disconnected
      throw new TypeError("Cannot read properties of undefined (reading 'unsubscribe')");
    }
    this.unsubscribed.push({ id, headers: headers ?? {} });
  }

  public async deactivate() {
    this.deactivated = true;
    this.connected = false;
    this.active = false;
  }

  public subscribe(destination: string, callback: (m: any) => void, headers: any) {
    const sub = { destination, callback, headers, id: headers?.id ?? `auto-${this.subscriptions.length}`, unsubscribe: sinon.stub() };
    this.subscriptions.push(sub);
    return sub as any;
  }

  public publish(params: { destination: string; body: string; headers?: any }) {
    if (!this.connected) {
      throw new TypeError("Cannot read properties of undefined (reading 'publish')");
    }
    this.published.push({ destination: params.destination, body: params.body, headers: params.headers ?? {} });

    const receipt = params.headers?.receipt;
    if (receipt && this.autoReceipt && this.receiptWatchers.has(receipt)) {
      // simulate broker RECEIPT frame
      this.receiptWatchers.get(receipt)!();
    }
  }

  public watchForReceipt(receiptId: string, cb: () => void) {
    this.receiptWatchers.set(receiptId, cb);
  }

  // ---- test helpers ----

  public simulateConnect() {
    // mirror stompjs: beforeConnect runs before the connection is announced
    void this.beforeConnect();
    this.connected = true;
    this.active = true;
    this.onConnect({ headers: {}, body: '' });
  }

  public simulateDrop() {
    this.connected = false;
    this.onWebSocketClose({});
  }
}

/**
 * Test subclass that swaps the real stompjs client for the fake via the
 * `createClient` seam and exposes the protected state we assert on.
 */
class TestableStompClient extends StompQueueClient {
  public fake!: FakeStompClient;

  protected createClient(config: any) {
    this.fake = new FakeStompClient(config);
    return this.fake as any;
  }

  public get subs() {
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
      queue: {
        routing: {
          TestEventDurable: '/topic/durable',
          // job whose failures dead-letter to a per-route channel
          RoutedJob: { channel: '/queue/routed-src', deadLetterChannel: '/queue/routed-dlq' },
          RetryRoutedJob: { channel: '/queue/retry-src', deadLetterChannel: '/queue/retry-dlq', maxRetries: 1 },
        },
      },
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
    };
  }
}

function options(extra: Record<string, unknown> = {}) {
  return connectionOptions({
    host: 'ws://localhost:61614/ws',
    name: `unit-${DateTime.now().toMillis()}-${Math.round(Math.random() * 1e6)}`,
    defaultQueueChannel: '/queue/default',
    defaultTopicChannel: '/topic/default',
    ...extra,
  });
}

const built: TestableStompClient[] = [];

/** Build a client and drive it to the connected state. */
async function connected(extra: Record<string, unknown> = {}, Client = TestableStompClient) {
  const c = new Client(options(extra));
  built.push(c);
  const p = c.resolve();
  c.fake.simulateConnect();
  await p;
  return c;
}

function qMessage(extra: Partial<IQueueMessage> = {}): IQueueMessage {
  return {
    CreatedAt: DateTime.now(),
    Name: 'TestEvent',
    Type: QueueMessageType.Event,
    Persistent: false,
    Priority: 0,
    ...extra,
  } as IQueueMessage;
}

function brokerMessage(body: unknown, headers: Record<string, string> = {}) {
  return {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers,
    ack: sinon.stub(),
    nack: sinon.stub(),
  };
}

function jobMessage(extra: Partial<IQueueMessage> = {}): IQueueMessage {
  return qMessage({ Name: 'TestJob', Type: QueueMessageType.Job, ...extra });
}

const tick = () => new Promise<void>((res) => setTimeout(res, 5));

function failingJob(extra: Partial<IQueueJob> = {}): IQueueJob {
  return { ...jobMessage(), RetryCount: 0, ...extra };
}

function subscriptionOn(c: TestableStompClient, destination: string) {
  const sub = c.fake.subscriptions.find((s) => s.destination === destination);
  if (!sub) throw new Error(`no subscription on ${destination}`);
  return sub;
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

@Event()
class OrderShipped extends QueueEvent {}

@Job()
class OrderPacked extends QueueJob {
  public execute(): Promise<void> {
    return Promise.resolve();
  }
}

const ORDERS = '/topic/VirtualTopic.orders';
const BILLING_QUEUE = '/queue/Consumer.billing.VirtualTopic.orders';
const RETRIED = { RetriedEvent: { maxRetries: 1, onEventFailure: 'retry', backoff: { kind: 'fixed', delayMs: 500 } } };
const virtual = (extra: Record<string, unknown> = {}) => connected({ options: { virtualTopics: true }, ...extra });
const retriedEvent = (extra: Partial<IQueueMessage> = {}) => qMessage({ Name: 'RetriedEvent', MessageId: 'm-1', ...extra });

describe('stomp queue transport - unit', function () {
  beforeEach(async () => {
    DI.clearCache();
    DI.register(ConnectionConf).as(Configuration);
    await DI.resolve(Configuration);
  });

  // a client that was dropped redials until it is disposed
  afterEach(() => Promise.all(built.splice(0).map((c) => c.dispose())));

  after(() => {
    DI.unregister(ConnectionConf);
  });

  describe('resolve / connection lifecycle', () => {
    it('resolves once the broker connects', async () => {
      const c = new TestableStompClient(options());
      const p = c.resolve();
      c.fake.simulateConnect();
      await expect(p).to.be.fulfilled;
    });

    it('rejects and deactivates on STOMP error before first connect', async () => {
      const c = new TestableStompClient(options());
      const p = c.resolve();
      c.fake.onStompError({ headers: { message: 'bad login' }, body: 'nope' });

      await expect(p).to.be.rejectedWith(UnexpectedServerError);
      expect(c.fake.deactivated).to.be.true;
    });

    it('rejects and deactivates on websocket error before first connect', async () => {
      const c = new TestableStompClient(options());
      const p = c.resolve();
      c.fake.onWebSocketError(new Error('refused'));

      await expect(p).to.be.rejectedWith(UnexpectedServerError);
      expect(c.fake.deactivated).to.be.true;
    });

    it('settles only once - a later error does not deactivate an established connection', async () => {
      const c = await connected();

      // a broker error AFTER a successful connect must only be logged
      expect(() => c.fake.onStompError({ headers: { message: 'transient' }, body: '' })).to.not.throw();
      expect(() => c.fake.onWebSocketError(new Error('blip'))).to.not.throw();

      expect(c.fake.deactivated).to.be.false;
    });

    /**
     * Regression: the `websocket` package's W3C shim dispatches an `error` Event whose
     * `target` walks into the TLSSocket -> HTTPParser -> socket cycle. The handler used to
     * JSON.stringify it, which threw BEFORE the initial-connect promise was settled - an
     * uncaughtException per attempt and a resolve() that hung forever.
     */
    function circularSocketEvent() {
      const socket: any = { constructor: { name: 'TLSSocket' } };
      socket.parser = { socket };
      return { type: 'error', target: { _client: { socket } } };
    }

    it('rejects ( not hangs ) on a circular websocket error event before first connect', async () => {
      const c = new TestableStompClient(options());
      const p = c.resolve();

      expect(() => c.fake.onWebSocketError(circularSocketEvent())).to.not.throw();

      await expect(p).to.be.rejectedWith(UnexpectedServerError, /websocket error/);
      expect(c.fake.deactivated).to.be.true;
    });

    it('survives a circular websocket error event after connect', async () => {
      const c = await connected();

      expect(() => c.fake.onWebSocketError(circularSocketEvent())).to.not.throw();
      expect(c.fake.deactivated).to.be.false;
    });

    it('carries the underlying socket error reason into the rejection', async () => {
      const c = new TestableStompClient(options());
      const p = c.resolve();

      // shape of the ErrorEvent `ws` hands to onerror
      const inner: any = new Error('connect ECONNREFUSED 127.0.0.1:61614');
      inner.code = 'ECONNREFUSED';
      c.fake.onWebSocketError({ type: 'error', message: inner.message, error: inner });

      await expect(p).to.be.rejectedWith(UnexpectedServerError, /ECONNREFUSED/);
    });

    it('logs the close code and reason without throwing', async () => {
      const c = await connected();

      expect(() => c.fake.onWebSocketClose({ code: 1006, reason: '' })).to.not.throw();
      expect(() => c.fake.onWebSocketClose({ code: 1002, reason: 'protocol error' })).to.not.throw();
      expect(() => c.fake.onWebSocketClose(undefined)).to.not.throw();
    });

    it('rejects and deactivates when the credential provider is not registered', async () => {
      const c = new TestableStompClient(options({ credentialProvider: 'NotRegisteredCredProvider' }));
      const p = c.resolve();

      await expect(c.fake.beforeConnect()).to.be.fulfilled;
      await expect(p).to.be.rejectedWith(UnexpectedServerError, /credentials/);
      expect(c.fake.deactivated).to.be.true;
    });

    it('asks the credential provider registered in the container that built the client', async () => {
      class ChildProvider {
        public getCredentials() {
          return Promise.resolve({ login: 'child-user', passcode: 'child-pass' });
        }
      }
      const clients: TestableStompClient[] = [];
      @PerInstanceCheck()
      class Built extends TestableStompClient {
        constructor(entry: IQueueConnectionOptions) {
          super(entry);
          clients.push(this);
        }
      }
      const child = DI.child();
      child.register(ChildProvider).as('ChildCredProvider');

      const resolving = child.resolve(Built, [options({ credentialProvider: 'ChildCredProvider' })]);
      await tick();
      const [client] = clients;
      await client.fake.beforeConnect();
      client.fake.simulateConnect();
      await resolving;

      expect(client.fake.connectHeaders).to.include({ login: 'child-user', passcode: 'child-pass' });
      await child.dispose();
    });

    it('honours a configured clientId when the container builds the client', async () => {
      const stub = sinon.stub(StompQueueClient.prototype, 'resolve').resolves();
      try {
        const c = await DI.resolve(StompQueueClient, [options({ clientId: 'replica-1' })]);
        expect(c.ClientId).to.eq('replica-1');
      } finally {
        stub.restore();
      }
    });

    it('hands stompjs a websocket factory instead of relying on a global WebSocket', async () => {
      const c = new TestableStompClient(options());
      const p = c.resolve();
      c.fake.simulateConnect();
      await p;

      expect(c.fake.config.webSocketFactory).to.be.a('function');
      expect((global as any).WebSocket === undefined || (global as any).WebSocket.name !== 'W3CWebSocket').to.be.true;
    });
  });

  describe('describeWebSocketError', () => {
    it('prefers the wrapped error message and code', () => {
      const inner: any = new Error('getaddrinfo ENOTFOUND mq.internal');
      inner.code = 'ENOTFOUND';
      expect(describeWebSocketError({ type: 'error', error: inner })).to.eq('getaddrinfo ENOTFOUND mq.internal ( ENOTFOUND )');
    });

    it('gives the reason for each address when a name with several addresses refuses', () => {
      const refused = new AggregateError([new Error('connect ECONNREFUSED ::1:61614'), new Error('connect ECONNREFUSED 127.0.0.1:61614')]);
      const error = Object.assign(refused, { code: 'ECONNREFUSED' });
      expect(describeWebSocketError({ type: 'error', message: '', error })).to.eq('connect ECONNREFUSED ::1:61614; connect ECONNREFUSED 127.0.0.1:61614 ( ECONNREFUSED )');
    });

    it('falls back to the event message, then type, then a placeholder', () => {
      expect(describeWebSocketError(new Error('boom'))).to.eq('boom');
      expect(describeWebSocketError({ type: 'error' })).to.eq("event 'error'");
      expect(describeWebSocketError(undefined)).to.eq('unknown error');
    });

    it('explains the connection-timeout close that ws reports', () => {
      const msg = describeWebSocketError(new Error('WebSocket was closed before the connection was established'));
      expect(msg).to.match(/connection timeout/);
    });

    it('never throws on a circular structure', () => {
      const e: any = { type: 'error' };
      e.target = { parser: { socket: e } };
      expect(() => describeWebSocketError(e)).to.not.throw();
    });
  });

  describe('subscribe', () => {
    it('subscribes with client-individual ack and prefetch 1', async () => {
      const c = await connected();
      await c.subscribe('/queue/work', sinon.stub().resolves());

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/work');
      expect(sub).to.exist;
      expect(sub!.headers.ack).to.eq('client-individual');
      expect(sub!.headers['activemq.prefetchSize']).to.eq('1');
    });

    it('uses options.prefetch for activemq.prefetchSize', async () => {
      const c = await connected({ options: { prefetch: 4 } });
      await c.subscribe('/queue/work', sinon.stub().resolves());

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/work');
      expect(sub!.headers['activemq.prefetchSize']).to.eq('4');
    });

    it('accepts a numeric string prefetch ( env / json config )', async () => {
      const c = await connected({ options: { prefetch: '8' } });
      await c.subscribe('/queue/work', sinon.stub().resolves());

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/work');
      expect(sub!.headers['activemq.prefetchSize']).to.eq('8');
    });

    it('re-applies the configured prefetch on reconnect', async () => {
      const c = await connected({ options: { prefetch: 3 } });
      await c.subscribe('/queue/work', sinon.stub().resolves());
      c.fake.subscriptions.length = 0;

      c.fake.simulateDrop();
      c.fake.simulateConnect();

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/work');
      expect(sub!.headers['activemq.prefetchSize']).to.eq('3');
    });

    it('records a subscription made before connect and applies it on connect', async () => {
      const c = new TestableStompClient(options());

      // subscribe BEFORE the connection is up
      await c.subscribe('/queue/early', sinon.stub().resolves());
      expect(c.subs.some((s) => s.key === '/queue/early')).to.be.true;
      expect(c.fake?.subscriptions ?? []).to.have.length(0);

      const p = c.resolve();
      c.fake.simulateConnect();
      await p;

      expect(c.fake.subscriptions.some((s) => s.destination === '/queue/early')).to.be.true;
    });

    it('does not subscribe the same channel twice for the same handler', async () => {
      const c = await connected();
      const handler = sinon.stub().resolves();
      await c.subscribe('/queue/dup', handler);
      await c.subscribe('/queue/dup', handler);

      const subs = c.fake.subscriptions.filter((s) => s.destination === '/queue/dup');
      expect(subs).to.have.length(1);
      subs[0].callback(brokerMessage(qMessage()));
      await tick();
      expect(handler.calledOnce).to.be.true;
    });

    it('refuses a second, different handler for a channel, and keeps the first one', async () => {
      const c = await connected();
      const first = sinon.stub().resolves();
      const second = sinon.stub().resolves();
      await c.subscribe('/queue/dup', first);
      await expect(c.subscribe('/queue/dup', second)).to.be.rejectedWith(InvalidArgument, /already has a handler/);

      const subs = c.fake.subscriptions.filter((s) => s.destination === '/queue/dup');
      expect(subs).to.have.length(1);
      subs[0].callback(brokerMessage(qMessage()));
      await tick();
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

      const subs = c.fake.subscriptions.filter((s) => s.destination === '/topic/default');
      expect(subs).to.have.length(1);
      subs[0].callback(brokerMessage(qMessage({ Name: 'EventA' })));
      await tick();
      expect(first.calledOnce).to.be.true;
      expect(second.called).to.be.false;
    });

    it('refuses a class whose later channel holds another handler, and registers nothing on the earlier one', async () => {
      const c = await connected();
      sinon.stub(c, 'getChannelForMessage').returns(['/queue/a', '/queue/b']);
      await c.subscribe(OrderShipped, sinon.stub().resolves());
      c.unsubscribe('/queue/a');

      await expect(c.subscribe(OrderShipped, sinon.stub().resolves())).to.be.rejectedWith(InvalidArgument, /already has a handler/);
      expect(c.subs.map((s) => s.key)).to.deep.equal(['/queue/b']);
    });

    it('keeps no handler when an overridden hook throws for a later channel', async () => {
      class OnlyQueueA extends TestableStompClient {
        protected override applySubscription(desc: StompQueueSubscription) {
          if (desc.channel !== '/queue/a') throw new Error('not allowed');
          super.applySubscription(desc);
        }
      }
      const c = await connected({}, OnlyQueueA);
      sinon.stub(c, 'getChannelForMessage').returns(['/queue/a', '/queue/b']);

      await expect(c.subscribe(OrderShipped, sinon.stub().resolves())).to.be.rejectedWith('not allowed');

      expect(c.subs).to.deep.equal([]);
      expect(subscriptionOn(c, '/queue/a').unsubscribe.calledOnce).to.eq(true);
    });

    it('refuses a subscribe after dispose()', async () => {
      const c = await connected();
      await c.dispose();

      await expect(c.subscribe('/queue/late', sinon.stub().resolves())).to.be.rejectedWith(UnexpectedServerError, /is disposed/);
      expect(c.subs).to.deep.equal([]);
    });

    it('delivers to every message class routed to the same channel and keeps the subscription until the last one leaves', async () => {
      class EventA {}
      class EventB {}
      const c = await connected();
      const a = sinon.stub().resolves();
      const b = sinon.stub().resolves();
      await c.subscribe(EventA as any, a);
      await c.subscribe(EventB as any, b);

      const subs = c.fake.subscriptions.filter((s) => s.destination === '/topic/default');
      expect(subs).to.have.length(1);

      const msg = brokerMessage(qMessage({ Name: 'EventB' }));
      subs[0].callback(msg);
      await tick();
      expect(a.calledOnce).to.be.true;
      expect(b.calledOnce).to.be.true;
      expect(msg.ack.calledOnce).to.be.true;

      c.unsubscribe(EventA as any);
      expect(subs[0].unsubscribe.called).to.be.false;
      c.unsubscribe(EventB as any);
      expect(subs[0].unsubscribe.calledOnce).to.be.true;
    });

    it('treats a failure in any message class sharing the channel as a failed message', async () => {
      class JobA {}
      class JobB {}
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe(JobA as any, sinon.stub().resolves());
      await c.subscribe(JobB as any, sinon.stub().rejects(new Error('boom')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/topic/default')!;
      sub.callback(brokerMessage(jobMessage()));
      await tick();

      expect(c.fake.published.some((p) => p.destination === '/queue/dlq')).to.be.true;
    });

    it('runs the handlers of one channel one after another, and settles the message when none is running', async () => {
      const c = await connected();
      const calls: string[] = [];
      await c.subscribe('/queue/shared', async () => {
        calls.push('first starts');
        await tick();
        calls.push('first ends');
      });
      sinon.stub(c, 'getChannelForMessage').returns(['/queue/shared']);
      await c.subscribe(OrderPacked, async () => {
        calls.push('second fails');
        throw new Error('boom');
      });

      const msg = brokerMessage(failingJob());
      msg.ack.callsFake(() => calls.push('settled'));
      subscriptionOn(c, '/queue/shared').callback(msg);
      await new Promise((resolve) => setTimeout(resolve, 40));

      expect(calls).to.deep.equal(['first starts', 'first ends', 'second fails', 'settled']);
    });

    it('does not run the handlers after one that fails, on the retry either', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      const failing = sinon.stub().rejects(new Error('boom'));
      const later = sinon.stub().resolves();
      await c.subscribe('/queue/shared', failing);
      sinon.stub(c, 'getChannelForMessage').returns(['/queue/shared']);
      await c.subscribe(OrderPacked, later);
      const sub = subscriptionOn(c, '/queue/shared');

      sub.callback(brokerMessage(failingJob({ RetryCount: 1 })));
      await tick();
      const retry = c.fake.published[0];
      sub.callback(brokerMessage(retry.body, retry.headers));
      await tick();

      expect(c.fake.published.map((p) => p.destination)).to.deep.equal(['/queue/shared', '/queue/dlq']);
      expect(failing.callCount).to.equal(2);
      expect(later.callCount).to.equal(0);
    });

    it('throws for a durable subscription without a subscription id', async () => {
      const c = await connected();
      await expect(c.subscribe('/topic/durable', sinon.stub().resolves(), undefined, true)).to.be.rejectedWith(InvalidArgument);
    });

    it('sets activemq.subscriptionName for durable subscriptions', async () => {
      const c = await connected();
      await c.subscribe('/topic/durable', sinon.stub().resolves(), 'sub-1', true);

      const sub = c.fake.subscriptions.find((s) => s.destination === '/topic/durable');
      expect(sub!.headers['activemq.subscriptionName']).to.eq('sub-1');
      expect(sub!.headers.id).to.eq('sub-1@/topic/durable');
    });
  });

  describe('reconnect', () => {
    it('replays all tracked subscriptions after a reconnect', async () => {
      const c = await connected();
      await c.subscribe('/queue/a', sinon.stub().resolves());
      await c.subscribe('/queue/b', sinon.stub().resolves());

      expect(c.fake.subscriptions).to.have.length(2);

      // socket drops, then comes back ( stompjs would auto-reconnect )
      c.fake.simulateDrop();
      c.fake.simulateConnect();

      // both subscriptions must be re-created on the new connection
      expect(c.fake.subscriptions.filter((s) => s.destination === '/queue/a')).to.have.length(2);
      expect(c.fake.subscriptions.filter((s) => s.destination === '/queue/b')).to.have.length(2);
    });
  });

  describe('emit', () => {
    it('publishes to the routed channel and resolves on broker receipt', async () => {
      const c = await connected();
      await c.emit(qMessage({ Name: 'TestEvent' }));

      expect(c.fake.published).to.have.length(1);
      expect(c.fake.published[0].destination).to.eq('/topic/default');
    });

    it('maps message metadata to STOMP headers', async () => {
      const c = await connected();
      await c.emit(
        qMessage({
          Type: QueueMessageType.Job,
          Persistent: true,
          Priority: 5,
          ScheduleDelay: 1000,
          ScheduleRepeat: 3,
          SchedulePeriod: 500,
          ScheduleCron: '* * * * *',
        }),
      );

      const h: Record<string, string> = c.fake.published[0].headers;
      expect(h.persistent).to.eq('true');
      expect(h.priority).to.eq('5');
      expect(h.AMQ_SCHEDULED_DELAY).to.eq('1000');
      expect(h.AMQ_SCHEDULED_REPEAT).to.eq('3');
      expect(h.AMQ_SCHEDULED_PERIOD).to.eq('500');
      expect(h.AMQ_SCHEDULED_CRON).to.eq('* * * * *');
      expect(h.receipt).to.be.a('string');
    });

    it('sends what was emitted while the broker was away once it is back', async () => {
      const c = await connected();
      c.fake.simulateDrop();
      const emits = Array.from({ length: 20 }, () => c.emit(qMessage()));
      await tick();
      expect(c.fake.published).to.have.length(0);

      c.fake.simulateConnect();
      await Promise.all(emits);

      expect(c.fake.published).to.have.length(20);
    });

    it('rejects an emit whose message has no JSON form at once, also while the broker is away', async () => {
      const c = await connected();
      c.fake.simulateDrop();

      await expect(c.emit(qMessage({ Name: 'NoJson', Total: 10n } as Partial<IQueueMessage>))).to.be.rejectedWith(TypeError, /BigInt/);
    });

    it('rejects an emit when the broker stays away for longer than every attempt waits', async () => {
      const c = await connected({ options: { emitReconnectTimeout: 20, emitRetries: 1, emitRetryDelay: 1 } });
      c.fake.simulateDrop();

      await expect(c.emit(qMessage())).to.be.rejectedWith(UnexpectedServerError, /Timeout waiting for queue connection/);
    });

    it('rejects an emit when the connection is down and reconnect is off', async () => {
      const c = await connected({ reconnectDelay: 0, options: { emitRetries: 1, emitRetryDelay: 1 } });
      c.fake.simulateDrop();

      await expect(c.emit(qMessage())).to.be.rejectedWith(UnexpectedServerError, /is down and does not reconnect/);
    });

    it('rejects when the broker never confirms the publish ( receipt timeout )', async () => {
      const c = await connected({ options: { receiptTimeout: 30, emitRetries: 0 } });
      c.fake.autoReceipt = false;

      await expect(c.emit(qMessage())).to.be.rejectedWith(UnexpectedServerError, /receipt/i);
    });

    it('re-sends an emit whose receipt was lost to a connection drop once reconnected', async () => {
      const c = await connected({ options: { receiptTimeout: 30, emitRetries: 2, emitRetryDelay: 10 } });
      c.fake.autoReceipt = false;

      const outcome = c.emit(qMessage()).then(
        () => 'sent',
        (err: unknown) => err,
      );
      await tick();
      c.fake.simulateDrop();
      await new Promise((resolve) => setTimeout(resolve, 300));
      c.fake.autoReceipt = true;
      c.fake.simulateConnect();

      expect(await outcome).to.eq('sent');
    });

    it('waits options.emitRetryDelay before a publish retry, not the retryDelay of jobs', async () => {
      const c = await connected({ retryDelay: 60000, options: { receiptTimeout: 5, emitRetries: 1, emitRetryDelay: 1 } });
      c.fake.autoReceipt = false;

      const err: unknown = await c.emit(qMessage()).catch((e: unknown) => e);

      expect(err).to.be.instanceOf(UnexpectedServerError);
      expect(c.fake.published).to.have.length(2);
    });

    it('rejects an emit waiting for a reconnect when the client is disposed', async () => {
      const c = await connected({ options: { receiptTimeout: 30, emitRetries: 1, emitRetryDelay: 10 } });
      c.fake.autoReceipt = false;

      const outcome = c.emit(qMessage()).then(
        () => 'sent',
        (err: unknown) => err,
      );
      await tick();
      c.fake.simulateDrop();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await c.dispose();

      expect(await outcome).to.be.instanceOf(UnexpectedServerError);
    });
  });

  describe('message ids and headers', () => {
    it('publishes MessageId as x-spinajs-message-id and Headers as STOMP headers, never as message-id', async () => {
      const c = await connected();
      await c.emit(qMessage({ MessageId: 'm-1', Headers: { traceparent: 't-1', 'x-app': 'a' } }));

      const h: Record<string, string> = c.fake.published[0].headers;
      expect(h['x-spinajs-message-id']).to.eq('m-1');
      expect(h['message-id']).to.eq(undefined);
      expect(h.traceparent).to.eq('t-1');
      expect(h['x-app']).to.eq('a');
    });

    it('does not let a Headers entry replace a transport header', async () => {
      const c = await connected();
      await c.emit(jobMessage({ Persistent: true, MessageId: 'm-1', Headers: { persistent: 'false', 'x-spinajs-message-id': 'other', destination: '/queue/elsewhere', 'message-id': 'x' } }));

      const h: Record<string, string> = c.fake.published[0].headers;
      expect(h.persistent).to.eq('true');
      expect(h.destination).to.eq(undefined);
      expect(h['message-id']).to.eq(undefined);
      expect(h['x-spinajs-message-id']).to.eq('m-1');
    });

    it("does not publish the transport's own headers from Headers, so a re-emitted message starts fresh", async () => {
      const c = await connected();
      await c.emit(jobMessage({ MessageId: 'm-1', Headers: { 'x-retry-count': '3', 'x-error': 'old', 'x-original-destination': '/queue/a', 'x-app': 'a' } }));

      const h: Record<string, string> = c.fake.published[0].headers;
      expect([h['x-retry-count'], h['x-error'], h['x-original-destination']]).to.deep.eq([undefined, undefined, undefined]);
      expect(h['x-app']).to.eq('a');
    });

    it('fills MessageId and the standard headers from the frame, ignoring the broker-owned message-id', async () => {
      const c = await connected();
      const received: IQueueMessage[] = [];
      await c.subscribe('/queue/ids', async (m) => void received.push(m));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/ids')!;
      sub.callback(brokerMessage({ ...jobMessage(), Headers: { 'x-app': 'a' } }, { 'message-id': 'ID:broker-1', 'x-spinajs-message-id': 'm-2', 'x-retry-count': '1', destination: '/queue/ids' }));
      await tick();

      expect(received[0].MessageId).to.eq('m-2');
      expect(received[0].Headers).to.deep.eq({ 'x-app': 'a', 'x-spinajs-message-id': 'm-2', 'x-retry-count': '1' });
    });

    it('keeps x-spinajs-message-id on the retry republish and the dead letter', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/fail', sinon.stub().rejects(new Error('boom')));
      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/fail')!;

      sub.callback(brokerMessage(jobMessage({ RetryCount: 1, MessageId: 'm-3' } as any)));
      await tick();
      sub.callback(brokerMessage(jobMessage({ RetryCount: 1, MessageId: 'm-3' } as any), { 'x-retry-count': '1' }));
      await tick();

      const retry: Record<string, string> = c.fake.published.find((p) => p.destination === '/queue/fail')!.headers;
      const dead: Record<string, string> = c.fake.published.find((p) => p.destination === '/queue/dlq')!.headers;
      expect(retry['x-spinajs-message-id']).to.eq('m-3');
      expect(dead['x-spinajs-message-id']).to.eq('m-3');
    });
  });

  describe('message handling / ack', () => {
    it('acks a message after the handler succeeds', async () => {
      const c = await connected();
      const handler = sinon.stub().resolves();
      await c.subscribe('/queue/ok', handler);

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/ok')!;
      const msg = brokerMessage(qMessage());
      sub.callback(msg);
      await tick();

      expect(handler.calledOnce).to.be.true;
      expect(msg.ack.calledOnce).to.be.true;
      expect(msg.nack.called).to.be.false;
    });

    it('does not treat an ack lost to a dropped socket as a job failure', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      const handler = sinon.stub().resolves();
      await c.subscribe('/queue/ok', handler);

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/ok')!;
      const msg = brokerMessage(jobMessage({ RetryCount: 2 } as any));
      msg.ack.throws(new TypeError("Cannot read properties of undefined (reading 'ack')"));
      sub.callback(msg);
      await tick();

      expect(handler.calledOnce).to.be.true;
      expect(c.fake.published, 'a processed job must not be retried or dead-lettered').to.have.length(0);
    });

    it('drops ( acks ) a failed EVENT - events are not retried or dead-lettered', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/topic/evt', sinon.stub().rejects(new Error('boom')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/topic/evt')!;
      const msg = brokerMessage(qMessage({ Type: QueueMessageType.Event }));
      sub.callback(msg);
      await tick();

      expect(msg.ack.calledOnce).to.be.true;
      expect(msg.nack.called).to.be.false;
      expect(c.fake.published.some((p) => p.destination === '/queue/dlq')).to.be.false;
    });

    it('drops ( acks ) a failed JOB when no dead-letter channel is configured', async () => {
      const c = await connected();
      await c.subscribe('/queue/fail', sinon.stub().rejects(new Error('boom')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/fail')!;
      const msg = brokerMessage(jobMessage()); // RetryCount undefined -> 0 -> straight to DLQ logic
      sub.callback(msg);
      await tick();

      // no DLQ + retries exhausted -> drop (ack) instead of nack-looping forever
      expect(msg.ack.calledOnce).to.be.true;
      expect(msg.nack.called).to.be.false;
    });

    it('dead-letters a PermanentJobFailure at once, with retries left', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/fail', sinon.stub().rejects(new PermanentJobFailure('access_denied', 'job FailingJob needs invoice:send on invoice')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/fail')!;
      const msg = brokerMessage(jobMessage({ Name: 'FailingJob', RetryCount: 3 } as any));
      sub.callback(msg);
      await tick();

      const dlq = c.fake.published.find((p) => p.destination === '/queue/dlq');
      expect(dlq, 'dead-lettered without a retry').to.exist;
      expect((dlq!.headers as Record<string, unknown>)['x-error']).to.eq('access_denied: job FailingJob needs invoice:send on invoice');
      expect(c.fake.published.filter((p) => p.destination === '/queue/fail')).to.have.length(0);
    });

    it('dead-letters a failed JOB ( RetryCount 0 ) and acks the original', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/fail', sinon.stub().rejects(new Error('boom')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/fail')!;
      const msg = brokerMessage(jobMessage({ Name: 'FailingJob' }));
      sub.callback(msg);
      await tick();

      expect(msg.ack.calledOnce).to.be.true;
      expect(msg.nack.called).to.be.false;

      const dlq = c.fake.published.find((p) => p.destination === '/queue/dlq');
      expect(dlq, 'message should be published to dead-letter channel').to.exist;
      expect(dlq!.headers['x-original-destination']).to.eq('/queue/fail');
      expect(dlq!.headers['x-error']).to.eq('boom');
    });

    it('prefers the per-route deadLetterChannel over the connection default', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/conn-dlq' });
      await c.subscribe('/queue/routed-src', sinon.stub().rejects(new Error('boom')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/routed-src')!;
      // Name 'RoutedJob' maps in routing to deadLetterChannel '/queue/routed-dlq'
      const msg = brokerMessage(jobMessage({ Name: 'RoutedJob' }));
      sub.callback(msg);
      await tick();

      expect(c.fake.published.some((p) => p.destination === '/queue/routed-dlq')).to.be.true;
      expect(c.fake.published.some((p) => p.destination === '/queue/conn-dlq')).to.be.false;
    });

    it('dead-letters a message with an unparseable body instead of leaving it unacked', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/bad', sinon.stub().resolves());

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/bad')!;
      const msg = brokerMessage('not-json{');
      sub.callback(msg);
      await tick();

      expect(msg.ack.calledOnce).to.be.true;
      expect(c.fake.published.some((p) => p.destination === '/queue/dlq')).to.be.true;
    });
  });

  describe('job retry ( RetryCount )', () => {
    it('does not ack a failed job until the broker confirms the retry republish', async () => {
      const c = await connected({ options: { receiptTimeout: 30 } });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));
      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/job')!;
      c.fake.autoReceipt = false;

      const msg = brokerMessage(jobMessage({ RetryCount: 2 } as any));
      sub.callback(msg);
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(msg.ack.called, 'acked before the retry was stored').to.be.false;
      expect(msg.nack.calledOnce).to.be.true;
      expect(c.fake.published.find((p) => p.destination === '/queue/job')!.headers.receipt).to.be.a('string');
    });

    it('does not ack a failed job until the broker confirms the dead-letter publish', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq', options: { receiptTimeout: 30 } });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));
      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/job')!;
      c.fake.autoReceipt = false;

      const msg = brokerMessage(jobMessage({ RetryCount: 0 } as any));
      sub.callback(msg);
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(msg.ack.called, 'acked before the dead letter was stored').to.be.false;
      expect(msg.nack.calledOnce).to.be.true;
    });

    it('retries up to the routing maxRetries when the job carries no RetryCount, then dead-letters', async () => {
      const c = await connected();
      await c.subscribe('/queue/retry-src', sinon.stub().rejects(new Error('boom')));
      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/retry-src')!;

      const first = brokerMessage(jobMessage({ Name: 'RetryRoutedJob' }));
      sub.callback(first);
      await tick();

      const retry = c.fake.published.find((p) => p.destination === '/queue/retry-src');
      expect(retry, 'first failure is retried').to.exist;
      expect(retry!.headers['x-retry-count']).to.eq('1');

      const second = brokerMessage(jobMessage({ Name: 'RetryRoutedJob' }), { 'x-retry-count': '1' });
      sub.callback(second);
      await tick();

      expect(second.ack.calledOnce).to.be.true;
      const dlq = c.fake.published.find((p) => p.destination === '/queue/retry-dlq');
      expect(dlq, 'second failure dead-letters').to.exist;
      expect(dlq!.headers['x-retry-count']).to.eq('1');
      expect(c.fake.published.filter((p) => p.destination === '/queue/retry-src'), 'no second republish').to.have.length(1);
    });

    it('prefers an explicit RetryCount on the job over the routing default', async () => {
      const c = await connected();
      await c.subscribe('/queue/retry-src', sinon.stub().rejects(new Error('boom')));
      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/retry-src')!;

      const msg = brokerMessage(jobMessage({ Name: 'RetryRoutedJob', RetryCount: 0 } as any));
      sub.callback(msg);
      await tick();

      expect(c.fake.published.some((p) => p.destination === '/queue/retry-src'), 'no retry republish').to.be.false;
      expect(c.fake.published.some((p) => p.destination === '/queue/retry-dlq')).to.be.true;
    });

    it('reschedules a failed job to the same channel with an incremented retry header', async () => {
      const c = await connected();
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/job')!;
      const msg = brokerMessage(jobMessage({ RetryCount: 2 } as any)); // attempt 0
      sub.callback(msg);
      await tick();

      expect(msg.ack.calledOnce).to.be.true; // original acked, retry republished
      const retry = c.fake.published.find((p) => p.destination === '/queue/job');
      expect(retry, 'job should be re-published to the same channel').to.exist;
      expect(retry!.headers['x-retry-count']).to.eq('1');
    });

    it('applies exponential backoff via AMQ_SCHEDULED_DELAY when retryDelay is set', async () => {
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/job')!;
      // already retried once -> next attempt is 2 -> delay = 100 * 2^(2-1) = 200
      const msg = brokerMessage(jobMessage({ RetryCount: 3 } as any), { 'x-retry-count': '1' });
      sub.callback(msg);
      await tick();

      const retry = c.fake.published.find((p) => p.destination === '/queue/job');
      expect(retry!.headers['x-retry-count']).to.eq('2');
      expect(retry!.headers.AMQ_SCHEDULED_DELAY).to.eq('200');
    });

    it('preserves priority and correlation-id on the retry republish', async () => {
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/job')!;
      const msg = brokerMessage(jobMessage({ RetryCount: 3, JobId: 'job-xyz', Priority: 7 } as any));
      sub.callback(msg);
      await tick();

      const retry = c.fake.published.find((p) => p.destination === '/queue/job')!;
      expect(retry.headers.priority).to.eq('7');
      expect(retry.headers['correlation-id']).to.eq('job-xyz');
    });

    it('nacks instead of acking when the broker never confirms the retry publish', async () => {
      const c = await connected({ options: { receiptTimeout: 20 } });
      c.fake.autoReceipt = false;
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/job')!;
      const msg = brokerMessage(jobMessage({ RetryCount: 2 } as any));
      sub.callback(msg);
      await new Promise<void>((res) => setTimeout(res, 50));

      expect(msg.ack.called).to.be.false;
      expect(msg.nack.calledOnce).to.be.true;
    });

    it('dead-letters the job once retries are exhausted', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/job')!;
      // attempt already at the limit -> no more retries -> DLQ
      const msg = brokerMessage(jobMessage({ RetryCount: 2 } as any), { 'x-retry-count': '2' });
      sub.callback(msg);
      await tick();

      expect(msg.ack.calledOnce).to.be.true;
      const dlq = c.fake.published.find((p) => p.destination === '/queue/dlq');
      expect(dlq).to.exist;
      expect(dlq!.headers['x-retry-count']).to.eq('2');
      // not re-published to the source channel
      expect(c.fake.published.some((p) => p.destination === '/queue/job')).to.be.false;
    });
  });

  describe('publish headers ( content-type / correlation-id )', () => {
    it('sets content-type application/json on every publish', async () => {
      const c = await connected();
      await c.emit(qMessage());
      expect(c.fake.published[0].headers['content-type']).to.eq('application/json');
    });

    it('sets correlation-id to the JobId for jobs, and omits it for events', async () => {
      const c = await connected();

      await c.emit(jobMessage({ JobId: 'job-123' } as any));
      await c.emit(qMessage()); // event, no JobId

      const job = c.fake.published.find((p) => p.headers['correlation-id']);
      expect(job!.headers['correlation-id']).to.eq('job-123');

      const evt = c.fake.published.find((p) => p.destination === '/topic/default');
      expect(evt!.headers['correlation-id']).to.be.undefined;
    });
  });

  describe('CreatedAt fidelity', () => {
    it('rehydrates a string CreatedAt into a luxon DateTime before the handler runs', async () => {
      const c = await connected();
      const handler = sinon.stub().resolves();
      await c.subscribe('/queue/dt', handler);

      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/dt')!;
      // serialize a message ( CreatedAt becomes an ISO string on the wire )
      const msg = brokerMessage(JSON.stringify(qMessage()));
      sub.callback(msg);
      await tick();

      const received = handler.firstCall.args[0];
      expect(DateTime.isDateTime(received.CreatedAt)).to.be.true;
    });
  });

  describe('unsubscribe', () => {
    it('unsubscribes the live subscription and forgets the descriptor', async () => {
      const c = await connected();
      await c.subscribe('/queue/x', sinon.stub().resolves());
      const sub = c.fake.subscriptions.find((s) => s.destination === '/queue/x')!;

      c.unsubscribe('/queue/x');

      expect(sub.unsubscribe.calledOnce).to.be.true;
      expect(c.subs.some((s) => s.key === '/queue/x')).to.be.false;
    });

    it('does not replay an unsubscribed channel after reconnect', async () => {
      const c = await connected();
      await c.subscribe('/queue/x', sinon.stub().resolves());
      c.unsubscribe('/queue/x');

      c.fake.simulateDrop();
      c.fake.simulateConnect();

      expect(c.fake.subscriptions.filter((s) => s.destination === '/queue/x')).to.have.length(1);
    });

    it('removes the broker-side durable subscription when removeDurable is set', async () => {
      const c = await connected();
      await c.subscribe('/topic/durable', sinon.stub().resolves(), 'sub-1', true);

      c.unsubscribe('/topic/durable', true);

      expect(c.fake.unsubscribed).to.have.length(1);
      expect(c.fake.unsubscribed[0].id).to.eq('sub-1@/topic/durable');
      expect(c.fake.unsubscribed[0].headers['activemq.subscriptionName']).to.eq('sub-1');
      expect(c.subs.length).to.eq(0);
    });

    it('forgets a durable subscription unsubscribed while disconnected and does not replay it', async () => {
      const c = await connected();
      await c.subscribe('/topic/durable', sinon.stub().resolves(), 'sub-1', true);
      c.fake.simulateDrop();

      expect(() => c.unsubscribe('/topic/durable', true)).to.not.throw();

      c.fake.simulateConnect();
      expect(c.fake.subscriptions.filter((s) => s.destination === '/topic/durable')).to.have.length(1);
    });
  });

  describe('readiness', () => {
    it('Connected reflects the live connection state', async () => {
      const c = new TestableStompClient(options());
      const p = c.resolve();
      expect(c.Connected).to.be.false;
      c.fake.simulateConnect();
      await p;
      expect(c.Connected).to.be.true;
    });

    it('whenReady resolves on ( re )connect and immediately when already connected', async () => {
      const c = new TestableStompClient(options());

      const readyP = c.whenReady();
      const resolvedEarly = c.resolve();
      c.fake.simulateConnect();
      await resolvedEarly;
      await expect(readyP).to.be.fulfilled;

      // already connected -> resolves immediately
      await expect(c.whenReady()).to.be.fulfilled;
    });

    it('whenReady rejects when the client is disposed', async () => {
      const c = new TestableStompClient(options());
      const outcome = c.whenReady().then(
        () => 'ready',
        (err: unknown) => err,
      );

      await c.dispose();

      expect(await outcome).to.be.instanceOf(UnexpectedServerError);
    });
  });

  describe('credentials / unhandled messages', () => {
    it('refreshes credentials via the configured provider before connecting', async () => {
      DI.register(
        class {
          public getCredentials() {
            return Promise.resolve({ login: 'dynamic-user', passcode: 'dynamic-pass' });
          }
        },
      ).as('TestCredProvider');

      const c = new TestableStompClient(options({ credentialProvider: 'TestCredProvider' }));
      const p = c.resolve();
      c.fake.simulateConnect();
      await p;
      await tick();

      expect(c.fake.connectHeaders.login).to.eq('dynamic-user');
      expect(c.fake.connectHeaders.passcode).to.eq('dynamic-pass');
    });

    it('logs unhandled messages without throwing', async () => {
      const c = await connected();
      expect(() => c.fake.onUnhandledMessage({ headers: { destination: '/topic/stray' }, body: 'hi' })).to.not.throw();
    });
  });

  describe('dispose', () => {
    it('deactivates the client', async () => {
      const c = await connected();
      await c.dispose();
      expect(c.fake.deactivated).to.be.true;
    });

    it('rejects a waiting emit at once, without the retries that are left', async () => {
      const c = await connected({ retryDelay: 5000 });
      c.fake.simulateDrop();
      const outcome = expect(c.emit(qMessage())).to.be.rejectedWith(UnexpectedServerError, /is disposed/);
      await tick();

      const started = Date.now();
      await c.dispose();
      await outcome;

      expect(Date.now() - started).to.be.lessThan(1000);
    });

    it('refuses an emit after dispose()', async () => {
      const c = await connected();
      await c.dispose();

      await expect(c.emit(qMessage())).to.be.rejectedWith(UnexpectedServerError, /is disposing/);
    });

    it('rejects whenReady() calls still waiting at dispose time', async () => {
      const c = new TestableStompClient(options());
      const readyP = c.whenReady();
      await c.dispose();

      await expect(readyP).to.be.rejectedWith(UnexpectedServerError);
    });
  });

  describe('client-id', () => {
    const settings = () => DI.get(Configuration)!;

    beforeEach(() => {
      settings().set('app.name', 'orders');
      settings().set('process.env.APP_ENV', 'production');
      settings().set('process.env.QUEUE_INSTANCE_ID', undefined);
    });

    it('uses app name, environment and connection name when nothing else is set, for a subclass too', async () => {
      const c = await connected({ name: 'jobs-a' });
      expect(c.ClientId).to.eq('orders-production-jobs-a');
    });

    it('appends options.clientIdSuffix and sends it in the CONNECT headers', async () => {
      const c = await connected({ name: 'jobs-b', clientId: 'app-prod-jobs', options: { clientIdSuffix: 'replica-2' } });
      expect(c.ClientId).to.eq('app-prod-jobs-replica-2');
      expect(c.fake.config.connectHeaders['client-id']).to.eq('app-prod-jobs-replica-2');
    });

    it('falls back to QUEUE_INSTANCE_ID for the suffix', async () => {
      settings().set('process.env.QUEUE_INSTANCE_ID', 'worker-1');
      const c = await connected({ name: 'jobs-c' });
      expect(c.ClientId).to.eq('orders-production-jobs-c-worker-1');
    });

    it('ignores an empty QUEUE_INSTANCE_ID', async () => {
      settings().set('process.env.QUEUE_INSTANCE_ID', '');
      const c = await connected({ name: 'jobs-d' });
      expect(c.ClientId).to.eq('orders-production-jobs-d');
    });

    it('is still known to a socket event after the configuration is gone', async () => {
      const c = await connected({ name: 'jobs-f' });
      DI.clearCache();

      expect(() => c.fake.onDisconnect()).to.not.throw();
      expect(c.ClientId).to.eq('orders-production-jobs-f');
    });

    it('explains a duplicate client-id refusal', async () => {
      const c = new TestableStompClient(options({ name: 'jobs-e' }));
      const p = c.resolve();
      c.fake.onStompError({ headers: { message: 'Broker: localhost - Client: jobs-e already connected from tcp://172.18.0.1:50000' }, body: '' });

      await expect(p).to.be.rejectedWith(UnexpectedServerError, /QUEUE_INSTANCE_ID/);
    });
  });

  describe('subscription identity', () => {
    class LedgerEvent extends QueueEvent {}
    class MailerEvent extends QueueEvent {}

    /** A topic hands every subscription its own copy of a message. */
    function publishToTopic(c: TestableStompClient, destination: string) {
      const copies = c.fake.subscriptions.filter((s) => s.destination === destination && !s.unsubscribe.called).map((s) => ({ sub: s, msg: brokerMessage(qMessage()) }));
      copies.forEach(({ sub, msg }) => sub.callback(msg));
      return copies.map(({ msg }) => msg);
    }

    it('keeps two subscription ids on one topic as two broker subscriptions', async () => {
      const c = await connected();
      const a = sinon.stub().resolves();
      const b = sinon.stub().resolves();
      await c.subscribe('/topic/shared', a, 'sub-a');
      await c.subscribe('/topic/shared', b, 'sub-b');

      const subs = c.fake.subscriptions.filter((s) => s.destination === '/topic/shared');
      expect(subs.map((s) => s.id)).to.deep.equal(['sub-a@/topic/shared', 'sub-b@/topic/shared']);

      subs[0].callback(brokerMessage(qMessage()));
      await tick();
      expect(a.calledOnce).to.equal(true);
      expect(b.called).to.equal(false);
    });

    it('gives every message of a topic to each subscription id, and each copy to its own handler only', async () => {
      const c = await connected();
      const a = sinon.stub().resolves();
      const b = sinon.stub().resolves();
      await c.subscribe('/topic/shared', a, 'sub-a');
      await c.subscribe('/topic/shared', b, 'sub-b');

      const copies = [...publishToTopic(c, '/topic/shared'), ...publishToTopic(c, '/topic/shared')];
      await tick();

      expect([a.callCount, b.callCount]).to.deep.equal([2, 2]);
      expect(copies.map((m) => m.ack.callCount)).to.deep.equal([1, 1, 1, 1]);
    });

    it('gives one subscription id on two channels two STOMP subscription ids', async () => {
      const c = await connected();
      await c.subscribe('/topic/a', sinon.stub().resolves(), 'billing');
      await c.subscribe('/topic/b', sinon.stub().resolves(), 'billing');
      expect(c.fake.subscriptions.map((s) => s.id)).to.deep.equal(['billing@/topic/a', 'billing@/topic/b']);
    });

    it('subscribes a channel and subscription id once, and refuses another handler for them', async () => {
      const c = await connected();
      const handler = sinon.stub().resolves();
      await c.subscribe('/topic/shared', handler, 'sub-a');
      await c.subscribe('/topic/shared', handler, 'sub-a');
      await expect(c.subscribe('/topic/shared', sinon.stub().resolves(), 'sub-a')).to.be.rejectedWith(InvalidArgument, /already has a handler/);
      expect(c.fake.subscriptions.filter((s) => s.destination === '/topic/shared')).to.have.length(1);
    });

    it('keeps one broker subscription on a queue, and refuses a second handler under another subscription id', async () => {
      const c = await connected();
      await c.subscribe('/queue/work', sinon.stub().resolves(), 'sub-a');
      await expect(c.subscribe('/queue/work', sinon.stub().resolves(), 'sub-b')).to.be.rejectedWith(InvalidArgument, /one subscriptionId per handler/);

      expect(c.fake.subscriptions.filter((s) => s.destination === '/queue/work')).to.have.length(1);
    });

    it('replays each subscription id after a reconnect and routes its messages to its own handler', async () => {
      const c = await connected();
      const a = sinon.stub().resolves();
      const b = sinon.stub().resolves();
      await c.subscribe('/topic/shared', a, 'sub-a');
      await c.subscribe('/topic/shared', b, 'sub-b');
      c.fake.subscriptions.length = 0;

      c.fake.simulateDrop();
      c.fake.simulateConnect();

      expect(c.fake.subscriptions.map((s) => s.id)).to.deep.equal(['sub-a@/topic/shared', 'sub-b@/topic/shared']);
      c.fake.subscriptions[1].callback(brokerMessage(qMessage()));
      await tick();
      expect([a.callCount, b.callCount]).to.deep.equal([0, 1]);
    });

    it('unsubscribes every subscription of a channel', async () => {
      const c = await connected();
      await c.subscribe('/topic/shared', sinon.stub().resolves(), 'sub-a');
      await c.subscribe('/topic/shared', sinon.stub().resolves(), 'sub-b');
      const subs = c.fake.subscriptions.filter((s) => s.destination === '/topic/shared');

      c.unsubscribe('/topic/shared');

      expect(subs.map((s) => s.unsubscribe.calledOnce)).to.deep.equal([true, true]);
      expect(c.subs.length).to.equal(0);
    });

    it('unsubscribes a message class from its own subscription id only', async () => {
      const c = await connected();
      const ledger = sinon.stub().resolves();
      const mailer = sinon.stub().resolves();
      await c.subscribe(LedgerEvent, ledger, 'ledger');
      await c.subscribe(MailerEvent, mailer, 'mailer');
      const subs = c.fake.subscriptions.filter((s) => s.destination === '/topic/default');

      c.unsubscribe(LedgerEvent);

      expect(subs.map((s) => [s.id, s.unsubscribe.called])).to.deep.equal([
        ['ledger@/topic/default', true],
        ['mailer@/topic/default', false],
      ]);
      publishToTopic(c, '/topic/default');
      await tick();
      expect([ledger.called, mailer.calledOnce]).to.deep.equal([false, true]);
    });

    it('removes only the durable subscription of the channel it is asked for', async () => {
      const c = await connected();
      await c.subscribe('/topic/durable', sinon.stub().resolves(), 'sub-1', true);
      await c.subscribe('/topic/other', sinon.stub().resolves(), 'sub-2', true);

      c.unsubscribe('/topic/durable', true);

      expect(c.fake.unsubscribed).to.deep.equal([{ id: 'sub-1@/topic/durable', headers: { 'activemq.subscriptionName': 'sub-1' } }]);
      expect(c.subs.map((d) => d.channel)).to.deep.equal(['/topic/other']);
    });

    it('leaves no subscription behind after dispose', async () => {
      const c = await connected();
      await c.subscribe('/topic/shared', sinon.stub().resolves(), 'sub-a');
      await c.subscribe('/topic/shared', sinon.stub().resolves(), 'sub-b');
      await c.subscribe('/queue/work', sinon.stub().resolves());

      await c.dispose();

      expect(c.subs.length).to.equal(0);
    });
  });

  describe('delivery decision', () => {
    it('republishes a failed job with the decision headers and AMQ_SCHEDULED_DELAY, acking after the receipt', async () => {
      const c = await connected({ retryDelay: 100 });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));
      const frame = brokerMessage(failingJob({ RetryCount: 2, MessageId: 'm-1' }));
      subscriptionOn(c, '/queue/job').callback(frame);
      await tick();

      const retry = c.fake.published.find((p) => p.destination === '/queue/job');
      expect(retry?.headers).to.include({ 'x-retry-count': '1', 'x-error': 'boom', 'x-spinajs-message-id': 'm-1', AMQ_SCHEDULED_DELAY: '100', persistent: 'true' });
      expect(frame.ack.calledOnce).to.equal(true);
    });

    it('dead-letters an exhausted job with x-original-destination, x-retry-count and x-error', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/job', sinon.stub().rejects(new Error('boom')));
      const frame = brokerMessage(failingJob({ RetryCount: 2, MessageId: 'm-1' }), { 'x-retry-count': '2' });
      subscriptionOn(c, '/queue/job').callback(frame);
      await tick();

      const dead = c.fake.published.find((p) => p.destination === '/queue/dlq');
      expect(dead?.headers).to.include({ 'x-original-destination': '/queue/job', 'x-retry-count': '2', 'x-error': 'boom', 'x-spinajs-message-id': 'm-1' });
      expect(frame.ack.calledOnce).to.equal(true);
    });

    it('dead-letters a NonRetryableError, matched by name, at once', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/job', sinon.stub().rejects(Object.assign(new Error('no'), { name: 'NonRetryableError' })));
      subscriptionOn(c, '/queue/job').callback(brokerMessage(failingJob({ RetryCount: 5 })));
      await tick();

      expect(c.fake.published.find((p) => p.destination === '/queue/dlq')?.headers).to.include({ 'x-error': 'no', 'x-retry-count': '0' });
      expect(c.fake.published.some((p) => p.destination === '/queue/job')).to.equal(false);
    });

    it('keeps the frame message id on the dead letter of an unparseable body', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/bad', sinon.stub().resolves());
      subscriptionOn(c, '/queue/bad').callback(brokerMessage('not-json{', { 'x-spinajs-message-id': 'm-7' }));
      await tick();

      expect(c.fake.published.find((p) => p.destination === '/queue/dlq')?.headers).to.include({ 'x-spinajs-message-id': 'm-7', 'x-original-destination': '/queue/bad' });
    });

    it('leaves a crashed frame neither acked nor nacked', async () => {
      const c = await connected({ defaultQueueDeadLetterChannel: '/queue/dlq' });
      await c.subscribe('/queue/job', sinon.stub().rejects(Object.assign(new Error('dead'), { crash: true })));
      const frame = brokerMessage(failingJob({ RetryCount: 3 }));
      subscriptionOn(c, '/queue/job').callback(frame);
      await tick();

      expect(frame.ack.called).to.equal(false);
      expect(frame.nack.called).to.equal(false);
      expect(c.fake.published).to.have.length(0);
    });

    it('retries an event consumed from a queue channel into that channel', async () => {
      await useRouting(RETRIED);
      const c = await connected();
      await c.subscribe('/queue/events', sinon.stub().rejects(new Error('boom')), 'billing');
      const frame = brokerMessage(retriedEvent());
      subscriptionOn(c, '/queue/events').callback(frame);
      await tick();

      expect(c.fake.published.map((p) => p.destination)).to.deep.equal(['/queue/events']);
      expect(c.fake.published[0].headers).to.include({ 'x-retry-count': '1', 'x-error': 'boom', AMQ_SCHEDULED_DELAY: '500', 'x-spinajs-message-id': 'm-1' });
      expect(frame.ack.calledOnce).to.equal(true);
    });

    it('republishes a RedeliverLater on a named subscription of a queue channel, and never nacks it', async () => {
      const c = await virtual();
      await c.subscribe('/queue/events', sinon.stub().rejects(queueRedelivery(5000, new Error('claim failed'))), 'billing');
      const frame = brokerMessage(qMessage({ MessageId: 'm-3' }));
      subscriptionOn(c, '/queue/events').callback(frame);
      await tick();

      expect(c.fake.published.map((p) => p.destination)).to.deep.equal(['/queue/events']);
      expect(c.fake.published[0].headers).to.include({ AMQ_SCHEDULED_DELAY: '5000', 'x-spinajs-message-id': 'm-3' });
      expect(frame.nack.called).to.equal(false);
      expect(frame.ack.calledOnce).to.equal(true);
    });

    it('subscribes a message class whose retried events are routed to a queue channel', async () => {
      await useRouting({ OrderShipped: { channel: '/queue/orders', maxRetries: 1, onEventFailure: 'retry' } });
      const c = await connected();
      await c.subscribe(OrderShipped, sinon.stub().resolves());
      expect(c.fake.subscriptions.map((s) => s.destination)).to.deep.equal(['/queue/orders']);
    });
  });

  describe('virtual topics', () => {
    it('declares RedeliversFailedEvents only with virtual topics', async () => {
      expect((await connected()).RedeliversFailedEvents).to.equal(false);
      expect((await virtual()).RedeliversFailedEvents).to.equal(true);
    });

    it('subscribes a named subscriber of a virtual topic to its consumer queue, without a durable subscription name', async () => {
      const c = await virtual();
      await c.subscribe(ORDERS, sinon.stub().resolves(), 'billing', true);

      expect(c.fake.subscriptions.map((s) => s.destination)).to.deep.equal([BILLING_QUEUE]);
      expect(subscriptionOn(c, BILLING_QUEUE).headers).to.not.have.property('activemq.subscriptionName');
    });

    it('subscribes an unnamed subscriber to the topic itself', async () => {
      const c = await virtual();
      await c.subscribe(ORDERS, sinon.stub().resolves());
      expect(c.fake.subscriptions.map((s) => s.destination)).to.deep.equal([ORDERS]);
    });

    it('retries an event into its consumer queue only', async () => {
      await useRouting(RETRIED);
      const c = await virtual();
      await c.subscribe(ORDERS, sinon.stub().rejects(new Error('billing fails')), 'billing');
      const frame = brokerMessage(retriedEvent());
      subscriptionOn(c, BILLING_QUEUE).callback(frame);
      await tick();

      expect(c.fake.published.map((p) => p.destination)).to.deep.equal([BILLING_QUEUE]);
      expect(c.fake.published[0].headers).to.include({ 'x-retry-count': '1', 'x-error': 'billing fails', AMQ_SCHEDULED_DELAY: '500', 'x-spinajs-message-id': 'm-1' });
      expect(frame.ack.calledOnce).to.equal(true);
    });

    it('retries a job consumed from a consumer queue into that queue', async () => {
      const c = await virtual();
      await c.subscribe(ORDERS, sinon.stub().rejects(new Error('boom')), 'billing');
      subscriptionOn(c, BILLING_QUEUE).callback(brokerMessage(failingJob({ RetryCount: 1 })));
      await tick();

      expect(c.fake.published.map((p) => p.destination)).to.deep.equal([BILLING_QUEUE]);
    });

    it('republishes a RedeliverLater into the consumer queue with its delay', async () => {
      const c = await virtual();
      await c.subscribe(ORDERS, sinon.stub().rejects(queueRedelivery(5000, new Error('claim failed'))), 'billing');
      const frame = brokerMessage(qMessage({ MessageId: 'm-2' }));
      subscriptionOn(c, BILLING_QUEUE).callback(frame);
      await tick();

      expect(c.fake.published.map((p) => p.destination)).to.deep.equal([BILLING_QUEUE]);
      expect(c.fake.published[0].headers).to.include({ AMQ_SCHEDULED_DELAY: '5000', 'x-spinajs-message-id': 'm-2' });
      expect(c.fake.published[0].headers).to.not.have.property('x-retry-count', '1');
      expect(frame.ack.calledOnce).to.equal(true);
    });

    it('writes x-forced-count, one above the received count, on a forced republish', async () => {
      const c = await virtual();
      await c.subscribe(ORDERS, sinon.stub().rejects(queueRedelivery(4000, new Error('claim failed'))), 'billing');
      subscriptionOn(c, BILLING_QUEUE).callback(brokerMessage(qMessage({ MessageId: 'm-5' }), { 'x-forced-count': '2' }));
      await tick();

      expect(c.fake.published[0].headers).to.include({ 'x-forced-count': '3', AMQ_SCHEDULED_DELAY: '4000' });
    });

    it('nacks a RedeliverLater on a subscription without a consumer queue, and never acks it', async () => {
      const c = await connected();
      await c.subscribe('/topic/plain', sinon.stub().rejects(queueRedelivery(5000, new Error('claim failed'))));
      const frame = brokerMessage(qMessage());
      subscriptionOn(c, '/topic/plain').callback(frame);
      await tick();

      expect(frame.nack.calledOnce).to.equal(true);
      expect(frame.ack.called).to.equal(false);
      expect(c.fake.published).to.have.length(0);
    });

    it('refuses to subscribe a message class whose route retries events where there is no consumer queue', async () => {
      await useRouting({ OrderShipped: { channel: '/topic/plain', maxRetries: 1, onEventFailure: 'retry' } });
      const plain = await connected();
      await expect(plain.subscribe(OrderShipped, sinon.stub().resolves(), 'billing')).to.be.rejectedWith(InvalidArgument, /onEventFailure/);
      expect(plain.fake.subscriptions).to.have.length(0);

      await useRouting({ OrderShipped: { channel: ORDERS, maxRetries: 1, onEventFailure: 'retry' } });
      const unnamed = await virtual();
      await expect(unnamed.subscribe(OrderShipped, sinon.stub().resolves())).to.be.rejectedWith(InvalidArgument, /onEventFailure/);

      const named = await virtual();
      await named.subscribe(OrderShipped, sinon.stub().resolves(), 'billing');
      expect(named.fake.subscriptions.map((s) => s.destination)).to.deep.equal([BILLING_QUEUE]);
    });

    it('subscribes a job class to a plain topic whose route retries events: a job is retried through its own queue', async () => {
      await useRouting({ OrderPacked: { channel: '/topic/plain', maxRetries: 1, onEventFailure: 'retry' } });
      const plain = await connected();
      await plain.subscribe(OrderPacked, sinon.stub().resolves());
      expect(plain.fake.subscriptions.map((s) => s.destination)).to.deep.equal(['/topic/plain']);
    });

    it('drops, with nothing republished, an event whose retry meets a raw subscription without a consumer queue', async () => {
      await useRouting(RETRIED);
      const c = await connected();
      await c.subscribe('/topic/plain', sinon.stub().rejects(new Error('boom')));
      const frame = brokerMessage(retriedEvent());
      subscriptionOn(c, '/topic/plain').callback(frame);
      await tick();

      expect(frame.ack.calledOnce).to.equal(true);
      expect(c.fake.published).to.have.length(0);
    });

    it('refuses, with virtual topics, a named subscription of a plain topic and a subscription id that is not one path element', async () => {
      const c = await virtual();
      await expect(c.subscribe('/topic/plain', sinon.stub().resolves(), 'billing')).to.be.rejectedWith(InvalidArgument, /VirtualTopic/);
      await expect(c.subscribe(ORDERS, sinon.stub().resolves(), 'billing.eu')).to.be.rejectedWith(InvalidArgument, /subscriptionId/);
      expect(c.fake.subscriptions).to.have.length(0);
    });

    it('refuses a subscription id with a comma, which ActiveMQ would split into a composite destination', async () => {
      const c = await virtual();
      await expect(c.subscribe(ORDERS, sinon.stub().resolves(), 'x,/queue/Consumer.other')).to.be.rejectedWith(InvalidArgument, /subscriptionId/);
      await expect(c.subscribe(ORDERS, sinon.stub().resolves(), 'x,/queue/other')).to.be.rejectedWith(InvalidArgument, /subscriptionId/);
      expect(c.fake.subscriptions).to.have.length(0);
    });

    it('stops consuming a consumer queue on unsubscribe, without a durable UNSUBSCRIBE', async () => {
      const c = await virtual();
      await c.subscribe(ORDERS, sinon.stub().resolves(), 'billing', true);
      const sub = subscriptionOn(c, BILLING_QUEUE);

      c.unsubscribe(ORDERS, true);

      expect(sub.unsubscribe.calledOnce).to.equal(true);
      expect(c.fake.unsubscribed).to.have.length(0);
      expect(c.subs.length).to.equal(0);
    });
  });

  describeQueueTransportConformance('stomp (fake broker)', fakeBrokerHarness);
});

type FakeSubscription = FakeStompClient['subscriptions'][number];
type BrokerFrame = ReturnType<typeof brokerMessage>;
interface StoredFrame {
  // a topic copy belongs to one subscription, a queue frame to whoever consumes the queue
  sub?: FakeSubscription;
  queue?: string;
  body: string;
  headers: Record<string, string>;
  at: number;
}

/**
 * ActiveMQ as the conformance cases see it: a topic copies a frame to each subscription and, for VirtualTopic.X, to each
 * Consumer.*.VirtualTopic.X queue that has a consumer; a queue hands a frame to one consumer; AMQ_SCHEDULED_DELAY waits
 * on a counter clock; a frame neither acked nor nacked stays with its consumer.
 */
async function fakeBrokerHarness(): Promise<TransportHarness> {
  await useRouting(conformanceRouting());
  const c = await virtual({ defaultQueueChannel: '/queue/conf', defaultTopicChannel: '/topic/VirtualTopic.conf', defaultQueueDeadLetterChannel: '/queue/conf.dlq' });
  let now = 0;
  let routed = 0;
  const stored: StoredFrame[] = [];
  const held: { item: StoredFrame; frame: BrokerFrame }[] = [];
  const live = () => c.fake.subscriptions.filter((s) => !s.unsubscribe.called);
  const consumerOf = (item: StoredFrame) => item.sub ?? live().find((s) => s.destination === item.queue);
  const topicOfConsumerQueue = (queue: string) => /^\/queue\/Consumer\.[^.]+\.(VirtualTopic\..+)$/.exec(queue)?.[1];

  const route = () => {
    for (const p of c.fake.published.slice(routed)) {
      const sent: Record<string, string> = p.headers;
      const headers = Object.fromEntries(Object.entries(sent).filter(([name]) => name !== 'receipt'));
      const at = now + Number(headers.AMQ_SCHEDULED_DELAY ?? 0);
      if (!p.destination.startsWith('/topic/')) {
        stored.push({ queue: p.destination, body: p.body, headers, at });
        continue;
      }
      const subscribed = new Set(live().map((s) => s.destination));
      live()
        .filter((s) => s.destination === p.destination)
        .forEach((sub) => stored.push({ sub, body: p.body, headers, at }));
      [...subscribed].filter((queue) => `/topic/${topicOfConsumerQueue(queue)}` === p.destination).forEach((queue) => stored.push({ queue, body: p.body, headers, at }));
    }
    routed = c.fake.published.length;
  };

  const deliverRound = async (): Promise<boolean> => {
    route();
    const due = stored.filter((item) => item.at <= now && consumerOf(item));
    for (const item of due) {
      stored.splice(stored.indexOf(item), 1);
      const frame = brokerMessage(item.body, { ...item.headers, destination: item.queue ?? item.sub?.destination ?? '' });
      held.push({ item, frame });
      consumerOf(item)?.callback(frame);
    }
    await tick();
    return due.length > 0 || c.fake.published.length > routed;
  };

  return {
    client: c,
    async deliverAll() {
      for (let round = 0; round < 50; round++) {
        if (!(await deliverRound())) return;
      }
    },
    async advance(ms) {
      now += ms;
    },
    async injectRaw(queue, body) {
      stored.push({ queue, body, headers: {}, at: now });
    },
    async redeliverUnsettled() {
      for (const { item, frame } of held.splice(0)) {
        if (!frame.ack.called && !frame.nack.called) stored.push({ ...item, at: now });
      }
    },
    async deadLetters(channel) {
      route();
      const dead = stored.filter((item) => item.queue === channel);
      dead.forEach((item) => stored.splice(stored.indexOf(item), 1));
      return dead.map((item) => ({ message: deadLetterBody(item.body), headers: readQueueHeaders(item.headers) }));
    },
    dispose: () => c.dispose(),
  };
}
