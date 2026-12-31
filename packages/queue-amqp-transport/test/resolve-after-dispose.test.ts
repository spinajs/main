import 'mocha';
import { expect } from 'chai';
import { EventEmitter } from 'node:events';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { UnexpectedServerError } from '@spinajs/exceptions';
import { IQueueConnectionOptions } from '@spinajs/queue';

import { AmqpQueueClient } from '../src/connection.js';
import { clientOptions } from './support/client-options.js';

const NAME = 'amqp-resolve-after-dispose';
const DISPOSED = `Queue connection ${NAME} is disposed`;
const DISPOSED_WHILE_CONNECTING = `Queue connection ${NAME} was disposed before it connected`;

type Call = [level: string, ...args: unknown[]];

class ProbeClient extends AmqpQueueClient {
  public readonly calls: Call[] = [];

  constructor(options: IQueueConnectionOptions) {
    super(clientOptions(options));
    const at =
      (level: string) =>
      (...args: unknown[]): void => {
        this.calls.push([level, ...args]);
      };
    // @Logger injection does not run for a direct `new`.
    Object.defineProperty(this, 'Log', {
      configurable: true,
      value: { trace: at('trace'), debug: at('debug'), info: at('info'), success: at('success'), warn: at('warn'), error: at('error'), fatal: at('fatal'), security: at('security') },
    });
  }

  public get live(): boolean {
    return this.Connected;
  }

  public logged(level: string, start: string): Call[] {
    return this.calls.filter(([at, , template]) => at === level && typeof template === 'string' && template.startsWith(start));
  }
}

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

/** The parts of an amqplib ChannelModel that connect() and dispose() use; no socket behind it. */
interface IFakeModel {
  closes: number;
  handlers: Map<string, () => void>;
}

function fakeModel(): IFakeModel & Record<string, unknown> {
  const channel = { on: () => channel, prefetch: () => Promise.resolve(), close: () => Promise.resolve() };
  const model = {
    closes: 0,
    handlers: new Map<string, () => void>(),
    on: (event: string, handler: () => void) => {
      model.handlers.set(event, handler);
      return model;
    },
    createConfirmChannel: () => Promise.resolve(channel),
    createChannel: () => Promise.resolve(channel),
    close: () => {
      model.closes++;
      return Promise.resolve();
    },
  };
  return model;
}

/**
 * Replaces createConnection on the instance, as broker-url-redacted.test.ts does: no broker, no socket. With `holdCall`,
 * that call stays pending until `release()`.
 */
function fakeBroker(client: AmqpQueueClient, holdCall?: number): { calls: () => number; models: IFakeModel[]; release: () => void } {
  const models: IFakeModel[] = [];
  let calls = 0;
  let release: () => void = () => undefined;
  Object.defineProperty(client, 'createConnection', {
    value: () => {
      calls++;
      const model = fakeModel();
      models.push(model);
      if (calls !== holdCall) return Promise.resolve(model);
      return new Promise((resolve) => {
        release = () => resolve(model);
      });
    },
  });
  return { calls: () => calls, models, release: () => release() };
}

function options(): IQueueConnectionOptions {
  return { name: NAME, service: 'AmqpQueueClient', host: '127.0.0.1', port: 1, login: 'made-up-user', password: 'made-up-passcode', reconnectDelay: 50 };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Outcome = { state: 'resolved' } | { state: 'rejected'; error: unknown } | { state: 'pending' };

async function settledWithin(promise: Promise<void>, ms: number): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => resolve({ state: 'pending' }), ms);
  });
  try {
    return await Promise.race([promise.then((): Outcome => ({ state: 'resolved' }), (error: unknown): Outcome => ({ state: 'rejected', error })), pending]);
  } finally {
    clearTimeout(timer);
  }
}

const messageOf = (outcome: Outcome): string => (outcome.state === 'rejected' && outcome.error instanceof Error ? outcome.error.message : `not rejected: ${outcome.state}`);

describe('amqp transport - resolve() after dispose() refuses', function () {
  this.timeout(15000);

  let unhandled: unknown[] = [];
  let savedListeners: NodeJS.UnhandledRejectionListener[] = [];
  const record = (reason: unknown): void => {
    unhandled.push(reason);
  };

  beforeEach(async () => {
    DI.clearCache();
    DI.register(QuietConf).as(Configuration);
    await DI.resolve(Configuration);

    unhandled = [];
    savedListeners = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', record);
  });

  afterEach(() => {
    process.removeListener('unhandledRejection', record);
    for (const listener of savedListeners) process.on('unhandledRejection', listener);
  });

  it('rejects resolve() after dispose() without opening a connection', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client);
    expect((await settledWithin(client.dispose(), 1000)).state).to.equal('resolved');

    const outcome = await settledWithin(client.resolve(), 2000);

    // one assertion, so a failure shows every part at once
    expect({ state: outcome.state, message: messageOf(outcome), createConnection: broker.calls(), connected: client.live }).to.deep.equal({ state: 'rejected', message: DISPOSED, createConnection: 0, connected: false });
    expect(outcome.state === 'rejected' ? outcome.error : undefined).to.be.instanceOf(UnexpectedServerError);
    expect(client.logged('info', 'Connecting to AMQP queue')).to.deep.equal([]);
    expect(unhandled).to.have.length(0);
  });

  it('a second dispose() closes nothing again', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client);
    await client.resolve();

    await Promise.all([client.dispose(), client.dispose()]);

    expect(broker.models.map((model) => model.closes)).to.deep.equal([1]);
  });

  it('closes a connection that opens after dispose() and rejects the pending resolve()', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client, 1);
    const resolving = settledWithin(client.resolve(), 2000);
    await pause(20);
    expect((await settledWithin(client.dispose(), 1000)).state).to.equal('resolved');

    broker.release();
    const outcome = await resolving;

    expect({ state: outcome.state, message: messageOf(outcome), closes: broker.models.map((model) => model.closes), connected: client.live, handlers: [...broker.models[0].handlers.keys()] }).to.deep.equal({
      state: 'rejected',
      message: DISPOSED_WHILE_CONNECTING,
      closes: [1],
      connected: false,
      // only the listener that hears a close error; no 'close' handler, which would schedule a reconnect
      handlers: ['error'],
    });
    expect(outcome.state === 'rejected' ? outcome.error : undefined).to.be.instanceOf(UnexpectedServerError);
    expect(unhandled).to.have.length(0);
  });

  it('closes a reconnect connection that opens after dispose() and schedules no further reconnect', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client, 2);
    expect((await settledWithin(client.resolve(), 2000)).state).to.equal('resolved');

    // the broker drops the connection: the reconnect runs after reconnectDelay and its connect stays pending
    broker.models[0].handlers.get('close')?.();
    for (let waited = 0; waited < 2000 && broker.calls() < 2; waited += 10) await pause(10);
    expect((await settledWithin(client.dispose(), 1000)).state).to.equal('resolved');
    broker.release();
    await pause(300);

    // dispose() closes the dropped first connection, which this.Connection still holds; the late second one is closed by connect()
    expect({ calls: broker.calls(), closes: broker.models.map((model) => model.closes), connected: client.live }).to.deep.equal({ calls: 2, closes: [1, 1], connected: false });
    expect(client.logged('warn', 'AMQP connection ${connection} is down')).to.have.length(1);
    expect(unhandled).to.have.length(0);
  });

  it('a socket error while closing a connection that opened after dispose() is not an uncaught exception', async () => {
    class ErroringModel extends EventEmitter {
      public closes = 0;
      close(): Promise<void> {
        this.closes++;
        // amqplib re-emits a socket error during the close handshake as 'error' on the ChannelModel
        return new Promise((_resolve, reject) =>
          setImmediate(() => {
            const err = new Error('read ECONNRESET');
            this.emit('error', err);
            reject(err);
          }),
        );
      }
    }
    const late = new ErroringModel();
    let release: () => void = () => undefined;
    const client = new ProbeClient(options());
    Object.defineProperty(client, 'createConnection', { value: () => new Promise((resolve) => (release = () => resolve(late))) });
    const resolving = settledWithin(client.resolve(), 2000);
    await pause(20);
    expect((await settledWithin(client.dispose(), 1000)).state).to.equal('resolved');
    release();
    const outcome = await resolving;

    expect({ state: outcome.state, message: messageOf(outcome), closes: late.closes }).to.deep.equal({ state: 'rejected', message: DISPOSED_WHILE_CONNECTING, closes: 1 });
    expect(client.logged('warn', 'Error while closing AMQP connection')).to.have.length(1);
    expect(unhandled).to.have.length(0);
  });

  it('control: resolve() connects as before when the client was never disposed', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client);
    try {
      expect((await settledWithin(client.resolve(), 2000)).state).to.equal('resolved');
      expect({ calls: broker.calls(), connected: client.live }).to.deep.equal({ calls: 1, connected: true });
    } finally {
      await settledWithin(client.dispose(), 1000);
    }
  });

  it('control: a lost connection reconnects as before', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client);
    try {
      expect((await settledWithin(client.resolve(), 2000)).state).to.equal('resolved');
      broker.models[0].handlers.get('close')?.();
      for (let waited = 0; waited < 2000 && !(broker.calls() === 2 && client.live); waited += 10) await pause(10);

      expect({ calls: broker.calls(), connected: client.live, closes: broker.models.map((model) => model.closes) }).to.deep.equal({ calls: 2, connected: true, closes: [0, 0] });
    } finally {
      await settledWithin(client.dispose(), 1000);
    }
  });
});
