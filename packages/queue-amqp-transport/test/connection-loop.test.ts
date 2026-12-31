import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { IQueueMessage, QueueMessageType } from '@spinajs/queue';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { EventEmitter } from 'events';
import { DateTime } from 'luxon';
import * as sinon from 'sinon';
import { AmqpQueueClient } from '../src/connection.js';
import { clientOptions } from './support/client-options.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Confirm = (err: Error | null) => void;

class LoopChannel extends EventEmitter {
  public published: string[] = [];
  public unconfirmed: Confirm[] = [];
  public consumers = new Map<string, (msg: unknown) => void>();

  constructor(private readonly broker: LoopBroker) {
    super();
  }

  public prefetch(): Promise<void> {
    this.broker.onPrefetch?.();
    return Promise.resolve();
  }

  public assertQueue = (queue: string) => Promise.resolve({ queue });

  public consume(queue: string, onMessage: (msg: unknown) => void): Promise<{ consumerTag: string }> {
    this.consumers.set(queue, onMessage);
    this.broker.onConsume?.();
    return Promise.resolve({ consumerTag: 'ct' });
  }

  public cancel = () => Promise.resolve();
  public ack = () => undefined;
  public nack = () => undefined;

  public publish(_exchange: string, _queue: string, content: Buffer, _options: unknown, confirm: Confirm): boolean {
    this.published.push((JSON.parse(content.toString()) as { Name: string }).Name);
    if (this.broker.holdConfirms) this.unconfirmed.push(confirm);
    else confirm(this.broker.refusePublishes ? new Error('publish refused') : null);
    return true;
  }

  public close(): Promise<void> {
    this.unconfirmed.splice(0).forEach((confirm) => confirm(this.broker.confirmOnClose ? null : new Error('channel closed')));
    return Promise.resolve();
  }
}

class LoopConnection extends EventEmitter {
  public closes = 0;
  public readonly publishing: LoopChannel;
  public readonly consuming: LoopChannel;

  constructor(private readonly broker: LoopBroker) {
    super();
    this.publishing = new LoopChannel(broker);
    this.consuming = new LoopChannel(broker);
  }

  public createConfirmChannel = () => Promise.resolve(this.publishing);
  public createChannel(): Promise<LoopChannel> {
    this.broker.onCreateChannel?.();
    return Promise.resolve(this.consuming);
  }

  public close(): Promise<void> {
    this.closes++;
    return Promise.resolve();
  }

  /** As amqplib does it: a dead connection refuses the publishes that wait for a confirm. */
  public drop(): void {
    this.publishing.unconfirmed.splice(0).forEach((confirm) => confirm(new Error('channel closed')));
    this.emit('close');
  }
}

class LoopBroker {
  public connections: LoopConnection[] = [];
  /** Fake-clock time of every dial. */
  public dials: number[] = [];
  public refuseDials = false;
  public refusePublishes = false;
  public holdConfirms = false;
  public confirmOnClose = false;
  /** Run when the client asks, so what they do arrives together with the reply. */
  public onConsume?: () => void;
  public onPrefetch?: () => void;
  public onCreateChannel?: () => void;

  public get last(): LoopConnection {
    return this.connections[this.connections.length - 1];
  }

  public dial(): Promise<LoopConnection> {
    this.dials.push(Date.now());
    if (this.refuseDials) return Promise.reject(new Error('connect ECONNREFUSED'));
    this.connections.push(new LoopConnection(this));
    return Promise.resolve(this.last);
  }
}

class LoopClient extends AmqpQueueClient {
  public readonly broker = new LoopBroker();

  protected createConnection(): Promise<any> {
    return this.broker.dial();
  }
}

class QuietConf extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return { queue: { routing: {} }, logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

const job = (name: string): IQueueMessage => ({ CreatedAt: DateTime.now(), Name: name, Type: QueueMessageType.Job, Persistent: true, Priority: 0 });

/** What the promise did so far, without waiting for it. */
function watch(promise: Promise<unknown>): { state: string; reason?: Error } {
  const seen: { state: string; reason?: Error } = { state: 'pending' };
  void (async () => {
    try {
      await promise;
      seen.state = 'resolved';
    } catch (err) {
      Object.assign(seen, { state: 'rejected', reason: err });
    }
  })();
  return seen;
}

describe('amqp queue transport - keeping the connection', () => {
  let clock: sinon.SinonFakeTimers;

  const entry = (extra: Record<string, unknown> = {}) => clientOptions({ name: 'amqp-loop', service: 'AmqpQueueClient', host: 'localhost', defaultQueueChannel: '/queue/default', defaultTopicChannel: '/topic/default', reconnectDelay: 1000, ...extra });
  const connected = async (extra: Record<string, unknown> = {}) => {
    const client = new LoopClient(entry(extra));
    await client.resolve();
    return client;
  };
  /** Lets what is due now run; no time passes. */
  const settle = () => clock.tickAsync(0);

  beforeEach(async () => {
    DI.clearCache();
    DI.register(QuietConf).as(Configuration);
    await DI.resolve(Configuration);
    clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });

  afterEach(() => {
    clock.restore();
    sinon.restore();
    DI.unregister(QuietConf);
  });

  describe('emit', () => {
    it('sends a message that was on its way when the connection dropped again after the reconnect', async () => {
      const client = await connected();
      client.broker.holdConfirms = true;
      const emit = watch(client.emit(job('InFlight')));
      await settle();
      expect(client.broker.last.publishing.published).to.deep.equal(['InFlight']);

      client.broker.holdConfirms = false;
      client.broker.last.drop();
      await clock.tickAsync(5000);

      expect(emit.state).to.equal('resolved');
      expect(client.broker.connections).to.have.length(2);
      expect(client.broker.last.publishing.published).to.deep.equal(['InFlight']);
    });

    it('fails once every attempt has waited emitReconnectTimeout', async () => {
      const client = await connected({ options: { emitReconnectTimeout: 1000, emitRetries: 1 } });
      client.broker.refuseDials = true;
      client.broker.last.drop();
      const emit = watch(client.emit(job('Late')));

      await clock.tickAsync(1900);
      expect(emit.state).to.equal('pending');
      await clock.tickAsync(500);
      expect(emit.state).to.equal('rejected');
      expect(emit.reason?.message).to.match(/Timeout waiting for queue connection amqp-loop/);
    });

    it('waits about four minutes by default', async () => {
      const client = await connected();
      client.broker.refuseDials = true;
      client.broker.last.drop();
      const emit = watch(client.emit(job('Late')));

      await clock.tickAsync(239_000);
      expect(emit.state).to.equal('pending');
      await clock.tickAsync(5000);
      expect(emit.state).to.equal('rejected');
    });

    it('waits without a limit with emitReconnectTimeout 0', async () => {
      const client = await connected({ options: { emitReconnectTimeout: 0 } });
      client.broker.refuseDials = true;
      client.broker.last.drop();
      const emit = watch(client.emit(job('Patient')));
      await clock.tickAsync(3_600_000);
      expect(emit.state).to.equal('pending');

      client.broker.refuseDials = false;
      await clock.tickAsync(120_000);
      expect(emit.state).to.equal('resolved');
      expect(client.broker.last.publishing.published).to.deep.equal(['Patient']);
    });

    it('retries after emitRetryDelay, whatever retryDelay is', async () => {
      const client = await connected({ retryDelay: 600_000, options: { emitRetries: 1 } });
      client.broker.refusePublishes = true;
      const emit = watch(client.emit(job('Refused')));

      await clock.tickAsync(400);
      expect(client.broker.last.publishing.published).to.have.length(2);
      expect(emit.state).to.equal('rejected');
    });

    it('fails an attempt the broker does not confirm within receiptTimeout', async () => {
      const client = await connected({ receiptTimeout: 500, options: { emitRetries: 0 } });
      client.broker.holdConfirms = true;
      const emit = watch(client.emit(job('Unconfirmed')));

      await clock.tickAsync(500);
      expect(emit.reason?.message).to.equal('No confirm from the broker for a message on /queue/default within 500 ms');
    });
  });

  describe('dispose', () => {
    it('rejects at once an emit that waits for the connection', async () => {
      const client = await connected();
      client.broker.last.drop();
      const emit = watch(client.emit(job('Waiting')));
      await settle();

      const disposed = watch(client.dispose());
      await settle();
      expect(disposed.state).to.equal('resolved');
      expect(emit.reason?.message).to.match(/disposed before message could be sent/);
      await expect(client.emit(job('TooLate'))).to.be.rejectedWith(/disposed before message could be sent/);
    });

    it('rejects at once an emit that waits for its next attempt', async () => {
      const client = await connected({ options: { emitRetryDelay: 20_000 } });
      client.broker.refusePublishes = true;
      const emit = watch(client.emit(job('Refused')));
      await settle();
      expect(emit.state).to.equal('pending');

      const disposed = watch(client.dispose());
      await settle();
      expect(disposed.state).to.equal('resolved');
      expect(emit.reason?.message).to.match(/disposed before message could be sent/);
    });

    it('resolves an emit the broker confirms while the channel closes', async () => {
      const client = await connected();
      client.broker.holdConfirms = true;
      client.broker.confirmOnClose = true;
      const emit = watch(client.emit(job('LastOne')));
      await settle();

      await client.dispose();
      await settle();
      expect(emit.state).to.equal('resolved');
    });

    it('does not let the emit of a running handler wait for a connection that dropped meanwhile', async () => {
      const client = await connected();
      let emitted: ReturnType<typeof watch> | undefined;
      const { promise: go, resolve: proceed } = Promise.withResolvers<void>();
      await client.subscribe('/queue/work', async () => {
        await go;
        const emit = client.emit(job('FromHandler'));
        emitted = watch(emit);
        await emit;
      });
      client.broker.last.consuming.consumers.get('/queue/work')!({ content: Buffer.from(JSON.stringify(job('Work'))), properties: { headers: {} }, fields: {} });

      const disposed = watch(client.dispose());
      await settle();
      expect(disposed.state).to.equal('pending');

      client.broker.last.drop();
      proceed();
      await settle();
      expect(emitted?.reason?.message).to.match(/disposed before message could be sent/);
      await clock.tickAsync(10_000);
      expect(disposed.state).to.equal('resolved');
      expect(client.broker.dials).to.have.length(1);
    });

    it('stops the reconnect attempts', async () => {
      const client = await connected();
      client.broker.refuseDials = true;
      client.broker.last.drop();
      await clock.tickAsync(10_000);
      const dials = client.broker.dials.length;

      await client.dispose();
      await clock.tickAsync(3_600_000);
      expect(client.broker.dials).to.have.length(dials);
    });
  });

  describe('reconnect', () => {
    const waits = async (extra: Record<string, unknown>, total: number) => {
      const client = await connected(extra);
      client.broker.refuseDials = true;
      const dropped = Date.now();
      client.broker.last.drop();
      await clock.tickAsync(total);
      const at = [dropped, ...client.broker.dials.slice(1)];
      return at.slice(1).map((time, i) => time - at[i]);
    };

    it('waits longer before each attempt, up to maxReconnectDelay', async () => {
      const all = await waits({ reconnectDelay: 100, options: { maxReconnectDelay: 800 } }, 20_000);

      [100, 200, 400].forEach((delay, i) => expect(all[i], `wait ${i + 1}`).to.be.within(delay / 2, delay * 1.5));
      expect(all.length).to.be.greaterThan(10);
      expect(Math.max(...all)).to.equal(800);
    });

    it('spreads the attempts, so clients that lost one broker do not return together', async () => {
      const clients = await Promise.all(Array.from({ length: 10 }, () => connected()));
      clients.forEach((client) => client.broker.last.drop());
      await clock.tickAsync(2000);

      const returned = clients.map((client) => client.broker.dials[1]);
      expect(new Set(returned).size).to.be.greaterThan(5);
    });

    it('never dials in a tight loop, also with reconnectDelay 0', async () => {
      const all = await waits({ reconnectDelay: 0 }, 60_000);
      expect(all.length).to.be.within(5, 40);
    });

    it('runs once for a connection that reports its end twice', async () => {
      const client = await connected();
      const [first] = client.broker.connections;
      first.publishing.emit('close');
      first.drop();
      await clock.tickAsync(10_000);
      expect(client.broker.dials).to.have.length(2);

      first.emit('close');
      expect(client.IsConnected).to.equal(true);
      await clock.tickAsync(10_000);
      expect(client.broker.dials).to.have.length(2);
    });

    for (const reply of ['onPrefetch', 'onConsume'] as const) {
      for (const [what, lose] of [
        ['connection', (connection: LoopConnection) => connection.drop()],
        ['channel', (connection: LoopConnection) => connection.consuming.emit('close')],
      ] as const) {
        it(`dials again when the new ${what} closes together with the reply to ${reply === 'onPrefetch' ? 'prefetch' : 'the last consume'}`, async () => {
          const client = await connected();
          await client.subscribe('/queue/work', () => Promise.resolve());
          client.broker[reply] = () => {
            client.broker[reply] = undefined;
            lose(client.broker.last);
          };
          client.broker.last.drop();
          await clock.tickAsync(20_000);

          expect(client.broker.connections).to.have.length(3);
          expect(client.IsConnected).to.equal(true);
          expect([...client.broker.last.consuming.consumers.keys()]).to.deep.equal(['/queue/work']);
          await client.emit(job('AfterAll'));
        });
      }
    }

    it('dials again when the publish channel closes while the consume channel opens', async () => {
      const client = await connected();
      client.broker.onCreateChannel = () => {
        client.broker.onCreateChannel = undefined;
        client.broker.last.publishing.emit('close');
      };
      client.broker.last.drop();
      await clock.tickAsync(20_000);

      expect(client.broker.connections).to.have.length(3);
      expect(client.IsConnected).to.equal(true);
    });

    it('rejects the first connect when the connection closes before it is ready', async () => {
      const client = new LoopClient(entry());
      client.broker.onPrefetch = () => client.broker.last.drop();
      await expect(client.resolve()).to.be.rejectedWith(/amqp-loop was lost before it was ready/);
      expect(client.IsConnected).to.equal(false);
    });
  });
});
