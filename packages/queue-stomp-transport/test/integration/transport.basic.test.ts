import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { StompQueueClient } from '../../src/connection.js';
import { connectionOptions } from '../support/connection.js';
import { requireBroker, retryConnect, STOMP_LOGIN, STOMP_PASSWORD, STOMP_URL, waitFor } from './support/env.js';
import _ from 'lodash';
import { join, normalize, resolve } from 'path';
import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { QueueMessageType } from '@spinajs/queue';
import { DateTime } from 'luxon';
import * as sinon from 'sinon';

chai.use(chaiAsPromised);

const TestEventChannelName = `/topic/test-${DateTime.now().toMillis()}`;
const TestJobChannelName = `/queue/test-${DateTime.now().toMillis()}`;
const QUEUE_WAIT_TIME_MS = 1000;
// fixed destination names would collect leftovers from earlier, aborted runs on the same broker
const RunId = DateTime.now().toMillis();
const DurableTopic = `/topic/durable-${RunId}`;
const RoutedTopic = `/topic/routed-${RunId}`;
const RoutedQueue = `/queue/routed-${RunId}`;

export function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

function delivered(...stubs: sinon.SinonStub[]): Set<number> {
  return new Set(stubs.flatMap((s) => s.getCalls().map((c) => (c.args[0] as { Seq: number }).Seq)));
}

async function wait(amount: number) {
  return new Promise<void>((resolve) => {
    setTimeout(() => {
      resolve();
    }, amount);
  });
}

export class ConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      queue: {
        routing: {
          TestEventDurable: DurableTopic,
          TestEventRouted: RoutedTopic,
          TestJobRouted: RoutedQueue,
        },
      },
      logger: {
        targets: [
          {
            name: 'Empty',
            type: 'BlackHoleTarget',
            layout: '${datetime} ${level} ${message} ${error} duration: ${duration} ms (${logger})',
          },
        ],

        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
    };
  }
}

const qList: StompQueueClient[] = [];

async function q(extra: Record<string, unknown> = {}) {
  const q = await retryConnect(() => DI.resolve(StompQueueClient, [
    connectionOptions({
      host: STOMP_URL,
      login: STOMP_LOGIN,
      password: STOMP_PASSWORD,
      name: `test-id-${DateTime.now().toMillis()}-${Math.round(Math.random() * 1e6)}`,
      debug: true,
      defaultQueueChannel: TestJobChannelName,
      defaultTopicChannel: TestEventChannelName,
      ...extra,
    }),
  ]));

  qList.push(q);

  return q;
}

describe('stomp queue transport test', function () {
  this.timeout(20000);

  beforeEach(async () => {
    DI.clearCache();
    DI.register(ConnectionConf).as(Configuration);

    await DI.resolve(Configuration);
  });

  afterEach(async () => {
    for (const q of qList) {
      await q.dispose();
    }
    qList.length = 0;
  });

  before(async function () {
    await requireBroker(this);
  });

  after(() => {
    DI.unregister(ConnectionConf);
  });

  it('Should connect to queue server', async () => {
    await q();
  });

  it('Should throw when cannot connect to server', async () => {
    const p = DI.resolve(StompQueueClient, [
      connectionOptions({
        host: 'ws://localhost:61615/ws',
        name: 'test-id',
        debug: true,
      }),
    ]);

    await expect(p).to.be.rejected;
  });

  it('Should reject bad credentials', async () => {
    const p = DI.resolve(StompQueueClient, [connectionOptions({ host: STOMP_URL, login: STOMP_LOGIN, password: 'wrong', name: `bad-creds-${Date.now()}` })]);

    await expect(p).to.be.rejectedWith(/Cannot connect/);
  });

  it('Should emit job', async () => {
    const c = await q();

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestJob',
      Type: QueueMessageType.Job,
      Foo: 'bar',
      Persistent: false,
      Priority: 0
    };

    const s = sinon.stub().returns(Promise.resolve());

    await c.subscribe(TestJobChannelName, s);
    await c.emit(message);

    await wait(QUEUE_WAIT_TIME_MS);

    expect(s.calledOnce).to.be.true;
  });

  it('Should emit event', async () => {
    const c = await q();

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestEvent',
      Type: QueueMessageType.Event,
      Foo: 'far',
      Persistent: false,
      Priority: 0
    };

    const s = sinon.stub().returns(Promise.resolve());

    await c.subscribe(TestEventChannelName, s);
    await c.emit(message);

    await wait(QUEUE_WAIT_TIME_MS);

    expect(s.calledOnce).to.be.true;
  });

  it('Should emit multiple events', async () => {
    const c = await q();

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestEvent',
      Type: QueueMessageType.Event,
      Foo: 'far',
      Persistent: false,
      Priority: 0
    };

    const s = sinon.stub().returns(Promise.resolve());

    await c.subscribe(TestEventChannelName, s);
    await Promise.all([c.emit(message), c.emit(message), c.emit(message)]);

    await wait(QUEUE_WAIT_TIME_MS);

    expect(s.calledThrice).to.be.true;
  });

  it('Should emit durable event', async () => {
    const c = await q();

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestEventDurable',
      Type: QueueMessageType.Event,
      Foo: 'far',
      Persistent: false,
      Priority: 0
    };

    const s = sinon.stub().returns(Promise.resolve());

    await c.subscribe(DurableTopic, s, 'test-durable', true);
    await c.emit(message);

    await wait(QUEUE_WAIT_TIME_MS);

    expect(s.calledOnce).to.be.true;
    c.unsubscribe(DurableTopic);

    await c.emit(message);

    await wait(QUEUE_WAIT_TIME_MS);

    expect(s.calledOnce).to.be.true;

    await c.subscribe(DurableTopic, s, 'test-durable', true);

    await wait(QUEUE_WAIT_TIME_MS);

    expect(s.calledTwice).to.be.true;
  });

  it('Should register on job multiple subscribers', async function () {
    // 500 receipt-confirmed publishes; slow on a CPU-saturated Docker Desktop host
    this.timeout(60000);
    const c1 = await q();
    const c2 = await q();

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestJob',
      Type: QueueMessageType.Job,
      Foo: 'far',
      Persistent: false,
      Priority: 0
    };

    const s1 = sinon.stub().returns(Promise.resolve());
    const s2 = sinon.stub().returns(Promise.resolve());

    await c1.subscribe(TestJobChannelName, s1);
    await c2.subscribe(TestJobChannelName, s2);

    await Promise.all(Array.from({ length: 500 }, (_, Seq) => c1.emit({ ...message, Seq } as any)));

    // at-least-once: a publish whose receipt times out under load is re-sent, so count distinct messages
    await waitFor(() => delivered(s1, s2).size === 500, 45000, '500 distinct jobs consumed');
  });

  it('Should register on event multiple subscribers', async () => {
    const c1 = await q();
    const c2 = await q();

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestEvent',
      Type: QueueMessageType.Event,
      Foo: 'far',
      Persistent: false,
      Priority: 0
    };

    const s1 = sinon.stub().returns(Promise.resolve());
    const s2 = sinon.stub().returns(Promise.resolve());

    await c1.subscribe(TestEventChannelName, s1);
    await c2.subscribe(TestEventChannelName, s2);

    await wait(QUEUE_WAIT_TIME_MS);

    await c1.emit(message);

    await wait(QUEUE_WAIT_TIME_MS);

    expect(s1.calledOnce).to.be.true;
    expect(s2.calledOnce).to.be.true;
  });

  it('Should route job with routing table', async function () {
    this.timeout(60000);
    const c1 = await q();

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestJobRouted',
      Type: QueueMessageType.Job,
      Foo: 'far',
      Persistent: false,
      Priority: 0
    };

    const s1 = sinon.stub().returns(Promise.resolve());

    await c1.subscribe(RoutedQueue, s1);

    await Promise.all(Array.from({ length: 500 }, (_, Seq) => c1.emit({ ...message, Seq } as any)));

    await waitFor(() => delivered(s1).size === 500, 45000, '500 distinct routed jobs consumed');
  });

  it('Should route event with routing table', async () => {
    const c = await q();

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestEventRouted',
      Type: QueueMessageType.Event,
      Foo: 'far',
      Persistent: false,
      Priority: 0
    };

    const s = sinon.stub().returns(Promise.resolve());

    await c.subscribe(RoutedTopic, s);
    await Promise.all([c.emit(message), c.emit(message), c.emit(message)]);

    await wait(QUEUE_WAIT_TIME_MS);

    expect(s.calledThrice).to.be.true;
  });

  it('Should unsubscribe', async () => {
    const c = await q();

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestEvent',
      Type: QueueMessageType.Event,
      Foo: 'far',
      Persistent: false,
      Priority: 0
    };

    const s = sinon.stub().returns(Promise.resolve());

    await c.subscribe(TestEventChannelName, s);
    await Promise.all([c.emit(message), c.emit(message)]);

    await wait(QUEUE_WAIT_TIME_MS);

    c.unsubscribe(TestEventChannelName);
    await c.emit(message);
    await wait(QUEUE_WAIT_TIME_MS);

    expect(s.calledTwice).to.be.true;
  });

  it('Should execute with delay', async () => {
    const c = await q();
    const s = sinon.stub().returns(Promise.resolve());

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestEvent',
      Type: QueueMessageType.Event,
      Foo: 'far',
      ScheduleDelay: 5000,
      Persistent: false,
      Priority: 0
    };

    await c.subscribe(TestEventChannelName, s);
    await c.emit(message);

    await wait(QUEUE_WAIT_TIME_MS);

    expect(s.calledOnce).to.be.false;

    await wait(QUEUE_WAIT_TIME_MS * 5);

    expect(s.calledOnce).to.be.true;
  });

  it('Should resubscribe and deliver after reconnect', async () => {
    // the connection lives less than reconnectDelay ( 5s ), so the transport waits one backoff, up to maxReconnectDelay
    const c = await q({ options: { maxReconnectDelay: 5000 } });
    const s = sinon.stub().returns(Promise.resolve());

    await c.subscribe(TestEventChannelName, s);
    await wait(QUEUE_WAIT_TIME_MS);

    // force a socket drop - the transport reconnects
    // and our onConnect handler must replay the tracked subscription
    c['Client'].forceDisconnect();

    // wait for reconnect ( 5s delay ) + resubscribe
    await wait(QUEUE_WAIT_TIME_MS * 8);

    await c.emit({
      CreatedAt: DateTime.now(),
      Name: 'TestEvent',
      Type: QueueMessageType.Event,
      Foo: 'far',
      Persistent: false,
      Priority: 0,
    } as any);

    await wait(QUEUE_WAIT_TIME_MS * 2);

    expect(s.called).to.be.true;
  });

  it('Should not block queue after job error', async () => {
    const sourceChannel = `/queue/src-${DateTime.now().toMillis()}`;
    const dlqChannel = `/queue/dlq-${DateTime.now().toMillis()}`;

    const c = await q({ defaultQueueChannel: sourceChannel, defaultQueueDeadLetterChannel: dlqChannel });

    // source handler always fails
    const failing = sinon.stub().returns(Promise.reject(new Error('boom')));
    // dead-letter handler should receive the failed message
    const dlqHandler = sinon.stub().returns(Promise.resolve());

    await c.subscribe(sourceChannel, failing);
    await c.subscribe(dlqChannel, dlqHandler);

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestFailingJob',
      Type: QueueMessageType.Job,
      Foo: 'bar',
      Persistent: false,
      Priority: 0,
    };

    await c.emit(message);

    await wait(QUEUE_WAIT_TIME_MS * 3);

    // the failing handler ran and the message was routed to the dead-letter queue,
    // so the source queue is not blocked by infinite redelivery
    expect(failing.called).to.be.true;
    expect(dlqHandler.calledOnce).to.be.true;
  });

  it('Should retry a failing job RetryCount times then dead-letter it', async () => {
    const sourceChannel = `/queue/retry-src-${DateTime.now().toMillis()}`;
    const dlqChannel = `/queue/retry-dlq-${DateTime.now().toMillis()}`;

    const c = await q({ defaultQueueChannel: sourceChannel, defaultQueueDeadLetterChannel: dlqChannel });

    const failing = sinon.stub().returns(Promise.reject(new Error('boom')));
    const dlqHandler = sinon.stub().returns(Promise.resolve());

    await c.subscribe(sourceChannel, failing);
    await c.subscribe(dlqChannel, dlqHandler);

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestRetryingJob',
      Type: QueueMessageType.Job,
      RetryCount: 2,
      Persistent: false,
      Priority: 0,
    };

    await c.emit(message);

    await wait(QUEUE_WAIT_TIME_MS * 4);

    // initial attempt + 2 retries = 3 executions, then routed to the dead-letter queue
    expect(failing.callCount).to.eq(3);
    expect(dlqHandler.calledOnce).to.be.true;
  });

  it('Should execute 10 times', async () => {
    const c = await q();
    const s = sinon.stub().returns(Promise.resolve());

    const message = {
      CreatedAt: DateTime.now(),
      Name: 'TestEvent',
      Type: QueueMessageType.Event,
      Foo: 'far',
      ScheduleDelay: 1000,
      ScheduleRepeat: 10,
      SchedulePeriod: 1000,
      Persistent: false,
      Priority: 0
    };

    await c.subscribe(TestEventChannelName, s);
    await c.emit(message);

    await wait(QUEUE_WAIT_TIME_MS);

    expect(s.calledOnce).to.be.false;

    await wait(QUEUE_WAIT_TIME_MS * 15);

    expect(s.callCount).to.eq(11);
  });
});
