import 'mocha';
import { expect } from 'chai';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setImmediate as nextTurn, setTimeout as pause } from 'node:timers/promises';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { QueueMessageType, type IQueueConnectionOptions, type IQueueJob, type IQueueMessage } from '@spinajs/queue';
import { DateTime } from 'luxon';
import WebSocket, { WebSocketServer } from 'ws';

import { StompQueueClient } from '../src/connection.js';
import { connectionOptions } from './support/connection.js';

const QUEUE = '/queue/orders';

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

/** Confirms every frame that asks for a receipt, and keeps what the client sent as `COMMAND id-or-destination`. */
class Broker {
  public readonly frames: string[] = [];
  public confirmsDisconnect = true;
  /** Resolves when the last socket of the client has closed. */
  public socketClosed: Promise<unknown>;
  private socket: WebSocket;
  private readonly server = new WebSocketServer({ host: '127.0.0.1', port: 0 });

  public async start(): Promise<void> {
    this.server.on('connection', (socket) => {
      this.socket = socket;
      this.socketClosed = once(socket, 'close');
      socket.on('message', (data: Buffer) => this.answer(data.toString()));
    });
    await once(this.server, 'listening');
  }

  public get url(): string {
    return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}/stomp`;
  }

  /** What the client sent after CONNECT and SUBSCRIBE. */
  public get sent(): string[] {
    return this.frames.filter((f) => !/^(CONNECT|SUBSCRIBE)\b/.test(f));
  }

  public deliver(id: string, message: Partial<IQueueJob> = {}): void {
    const body = JSON.stringify({ CreatedAt: DateTime.now(), Name: 'OrderPlaced', Type: QueueMessageType.Job, Persistent: true, Priority: 0, ...message });
    this.socket.send(`MESSAGE\nsubscription:sub-0\nmessage-id:${id}\nack:${id}\ndestination:${QUEUE}\n\n${body}\0`);
  }

  public drop(): void {
    this.socket.terminate();
  }

  public async stop(): Promise<void> {
    this.server.clients.forEach((c) => c.terminate());
    await new Promise((resolve) => this.server.close(resolve));
  }

  private answer(frame: string): void {
    const command = frame.split('\n', 1)[0];
    const header = (name: string) => new RegExp(`^${name}:(.*)$`, 'm').exec(frame)?.[1];
    if (!command) return;
    this.frames.push([command, command === 'SEND' ? header('destination') : header('id')].filter(Boolean).join(' '));
    if (command === 'CONNECT') this.socket.send('CONNECTED\nversion:1.2\n\n\0');
    if (command === 'DISCONNECT' && !this.confirmsDisconnect) return;
    const receipt = header('receipt');
    if (receipt) this.socket.send(`RECEIPT\nreceipt-id:${receipt}\n\n\0`);
  }
}

describe('stomp transport - dispose() and running handlers', () => {
  let broker: Broker;
  let client: StompQueueClient;

  beforeEach(async () => {
    DI.clearCache();
    DI.register(QuietConf).as(Configuration);
    await DI.resolve(Configuration);
    broker = new Broker();
    await broker.start();
  });

  afterEach(async () => {
    await client.dispose();
    await broker.stop();
    DI.clearCache();
  });

  async function connect(options: Partial<IQueueConnectionOptions> = {}): Promise<void> {
    client = new StompQueueClient(connectionOptions({ name: 'orders', host: broker.url, heartbeatIncoming: 0, heartbeatOutgoing: 0, defaultQueueChannel: QUEUE, defaultQueueDeadLetterChannel: '/queue/dead', ...options }));
    await client.resolve();
  }

  /** Delivers `m-1` to a handler that ends when `release` is called; `handled` counts the calls. */
  async function running(work: () => Promise<void> = () => Promise.resolve(), message: Partial<IQueueJob> = {}) {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const handled = { count: 0 };
    await client.subscribe(QUEUE, async () => {
      handled.count++;
      started.resolve();
      await gate.promise;
      await work();
    });
    broker.deliver('m-1', message);
    await started.promise;
    return { release: gate.resolve, handled };
  }

  const isPending = (p: Promise<unknown>) => Promise.race([p.then(() => false), pause(50).then(() => true)]);

  it('waits for the running handler and acks its message before it disconnects', async () => {
    await connect();
    const { release } = await running();

    const disposed = client.dispose();
    expect(await isPending(disposed)).to.eq(true);
    expect(broker.sent).to.deep.equal([]);

    release();
    await disposed;
    expect(broker.sent).to.deep.equal(['ACK m-1', 'DISCONNECT']);
  });

  it('leaves a message that arrives during the wait to the broker', async () => {
    await connect();
    const { release, handled } = await running();

    const disposed = client.dispose();
    broker.deliver('m-2');
    await pause(50);
    release();
    await disposed;

    expect(handled.count).to.eq(1);
    expect(broker.sent).to.deep.equal(['ACK m-1', 'DISCONNECT']);
  });

  it('lets the running handler emit during the wait', async () => {
    await connect();
    const next: IQueueMessage = { CreatedAt: DateTime.now(), Name: 'OrderPacked', Type: QueueMessageType.Job, Persistent: true, Priority: 0 };
    const { release } = await running(() => client.emit(next));

    const disposed = client.dispose();
    release();
    await disposed;

    expect(broker.sent).to.deep.equal([`SEND ${QUEUE}`, 'ACK m-1', 'DISCONNECT']);
  });

  it('waits for the dead letter of a handler that failed', async () => {
    await connect();
    const { release } = await running(() => Promise.reject(new Error('refused')));

    const disposed = client.dispose();
    release();
    await disposed;

    expect(broker.sent).to.deep.equal(['SEND /queue/dead', 'ACK m-1', 'DISCONNECT']);
  });

  it('waits for the retry copy of a job that failed', async () => {
    await connect();
    const { release } = await running(() => Promise.reject(new Error('refused')), { RetryCount: 1 });

    const disposed = client.dispose();
    release();
    await disposed;

    expect(broker.sent).to.deep.equal([`SEND ${QUEUE}`, 'ACK m-1', 'DISCONNECT']);
  });

  it('disconnects after shutdownTimeout, and a second dispose() does not wait again', async () => {
    await connect({ shutdownTimeout: 100 });
    const { release } = await running();

    const disposed = client.dispose();
    expect(await isPending(disposed)).to.eq(true);
    await disposed;

    expect(broker.sent).to.deep.equal(['DISCONNECT']);
    expect(await isPending(client.dispose())).to.eq(false);
    release();
    await nextTurn();
    expect(broker.sent).to.deep.equal(['DISCONNECT']);
  });

  it('does not wait with a shutdownTimeout of 0', async () => {
    await connect({ shutdownTimeout: 0 });
    const { release } = await running();

    expect(await isPending(client.dispose())).to.eq(false);
    release();
  });

  it('settles nothing after the disconnect, so the broker delivers the message again', async () => {
    await connect({ shutdownTimeout: 0, receiptTimeout: 200 });
    broker.confirmsDisconnect = false;
    const { release } = await running(() => Promise.reject(new Error('refused')));

    const disposed = client.dispose();
    release();
    await disposed;

    expect(broker.sent).to.deep.equal(['DISCONNECT']);
  });

  it('publishes an emit of the running handler after a drop during the wait', async () => {
    await connect({ reconnectDelay: 10 });
    const next: IQueueMessage = { CreatedAt: DateTime.now(), Name: 'OrderPacked', Type: QueueMessageType.Job, Persistent: true, Priority: 0 };
    const { release } = await running(() => client.emit(next));
    // a connection that lived shorter than reconnectDelay is not dialled again at once
    await pause(30);

    const disposed = client.dispose();
    broker.drop();
    await pause(20);
    release();
    await disposed;

    // no ACK: the message belonged to the dropped connection, and the broker delivers it again
    expect(broker.sent).to.deep.equal([`SEND ${QUEUE}`, 'DISCONNECT']);
  });

  it('closes the socket itself when the broker does not confirm the disconnect', async () => {
    await connect({ receiptTimeout: 100 });
    broker.confirmsDisconnect = false;

    const disposed = client.dispose();
    expect(await isPending(disposed)).to.eq(true);
    expect(await Promise.race([disposed.then(() => 'disposed'), pause(1000).then(() => 'waits')])).to.eq('disposed');
    expect(await Promise.race([broker.socketClosed.then(() => 'closed'), pause(1000).then(() => 'open')])).to.eq('closed');
  });
});
