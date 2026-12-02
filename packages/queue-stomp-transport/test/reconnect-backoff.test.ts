import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidArgument, UnexpectedServerError } from '@spinajs/exceptions';
import { IQueueConnectionOptions } from '@spinajs/queue';
import Stomp from '@stomp/stompjs';

import { StompQueueClient } from '../src/connection.js';

type Call = [level: string, ...args: unknown[]];

/** Plays stompjs with reconnectDelay 0: a closed socket leaves it ACTIVE and schedules nothing. */
class LoopFake {
  public connected = false;
  public active = false;
  public activations = 0;
  public connectionTimeout = 0;
  public reconnectDelay = 0;
  public connectHeaders: Record<string, string> = {};
  public onConnect: () => void = () => undefined;
  public onDisconnect: () => void = () => undefined;
  public onStompError: (frame: unknown) => void = () => undefined;
  public onWebSocketError: (evt: unknown) => void = () => undefined;
  public onWebSocketClose: (evt?: unknown) => void = () => undefined;
  public onUnhandledMessage: (message: unknown) => void = () => undefined;
  public onChangeState: (state: Stomp.ActivationState) => void = () => undefined;
  public beforeConnect: () => void | Promise<void> = () => undefined;
  public debug: (line: string) => void = () => undefined;

  constructor(config: Stomp.StompConfig) {
    this.connectionTimeout = config.connectionTimeout ?? 0;
    this.reconnectDelay = config.reconnectDelay ?? 0;
  }

  public activate(): void {
    this.active = true;
    this.activations++;
  }

  public async deactivate(): Promise<void> {
    this.active = false;
    this.connected = false;
    await Promise.resolve();
  }

  public connect(): void {
    this.connected = true;
    this.onConnect();
  }

  /** The socket of a live connection or of an attempt closes. */
  public close(): void {
    this.connected = false;
    this.onWebSocketClose({ code: 1006 });
  }

  public subscribe(): { unsubscribe: () => void } {
    return { unsubscribe: () => undefined };
  }
}

class LoopClient extends StompQueueClient {
  public fake!: LoopFake;
  public readonly calls: Call[] = [];

  constructor(options: IQueueConnectionOptions) {
    super(options);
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

  public warned(start: string): Call[] {
    return this.calls.filter(([level, , template]) => level === 'warn' && typeof template === 'string' && template.startsWith(start));
  }

  protected override createClient(config: Stomp.StompConfig): Stomp.Client {
    this.fake = new LoopFake(config);
    return this.fake as unknown as Stomp.Client;
  }
}

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

function options(extra: Partial<IQueueConnectionOptions> = {}): IQueueConnectionOptions {
  return { name: 'loop', service: 'StompQueueClient', host: 'ws://127.0.0.1:61614/stomp', reconnectDelay: 20, connectionTimeout: 0, heartbeatIncoming: 0, heartbeatOutgoing: 0, options: { maxReconnectDelay: 80 }, ...extra };
}

describe('stomp transport - reconnect backoff', () => {
  let clock: sinon.SinonFakeTimers;

  beforeEach(async () => {
    DI.clearCache();
    DI.register(QuietConf).as(Configuration);
    await DI.resolve(Configuration);
    // jitter spreads a delay over [0.5x, 1.5x): 0.5 pins it to exactly 1x
    sinon.stub(Math, 'random').returns(0.5);
    clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'Date'] });
  });

  afterEach(() => {
    clock.restore();
    sinon.restore();
  });

  async function booted(extra: Partial<IQueueConnectionOptions> = {}): Promise<LoopClient> {
    const client = new LoopClient(options(extra));
    const booting = client.resolve();
    await clock.tickAsync(0);
    client.fake.connect();
    await booting;
    return client;
  }

  /** Fails the attempt in flight and counts the ms until the next one starts. */
  async function failAndWait(client: LoopClient): Promise<number> {
    const before = client.fake.activations;
    client.fake.close();
    let waited = 0;
    while (client.fake.activations === before && waited < 10000) {
      await clock.tickAsync(1);
      waited++;
    }
    return waited;
  }

  it('starts the first reconnect attempt at once after a drop', async () => {
    const client = await booted();
    client.fake.close();
    await clock.tickAsync(0);

    expect(client.fake.activations).to.equal(2);
    await client.dispose();
  });

  it('waits reconnectDelay * 2^(n-1) between failed attempts, capped at options.maxReconnectDelay', async () => {
    const client = await booted();
    client.fake.close();
    await clock.tickAsync(0);

    const gaps = [await failAndWait(client), await failAndWait(client), await failAndWait(client), await failAndWait(client)];

    expect(gaps).to.deep.equal([20, 40, 80, 80]);
    expect(client.warned('Reconnect attempt')).to.have.length(4);
    await client.dispose();
  });

  it('starts over at reconnectDelay after a successful reconnect', async () => {
    const client = await booted();
    client.fake.close();
    await clock.tickAsync(0);
    await failAndWait(client);
    await failAndWait(client);
    client.fake.connect();
    await clock.tickAsync(0);
    expect(client.Connected).to.equal(true);

    client.fake.close();
    await clock.tickAsync(0);

    expect(await failAndWait(client)).to.equal(20);
    await client.dispose();
  });

  it('keeps stompjs meaning of reconnectDelay 0: a dropped connection stays down', async () => {
    const client = await booted({ reconnectDelay: 0 });
    client.fake.close();
    await clock.tickAsync(1000);

    expect(client.fake.activations).to.equal(1);
    expect(client.warned('Reconnect is off')).to.have.length(1);
    await client.dispose();
  });

  it('dispose() during the wait between attempts ends the loop and leaves no timer', async () => {
    const client = await booted();
    client.fake.close();
    await clock.tickAsync(0);
    client.fake.close();
    await clock.tickAsync(5);

    await client.dispose();
    await clock.tickAsync(1000);

    expect(client.fake.activations).to.equal(2);
    expect(clock.countTimers()).to.equal(0);
  });

  it('an extender deactivating stompjs during an attempt ends the loop, also when the socket it closes then reports an error', async () => {
    const client = await booted();
    client.fake.close();
    await clock.tickAsync(0);

    // what stompjs does in deactivate(): DEACTIVATING, then the socket it closes errors and closes, then INACTIVE
    client.fake.active = false;
    client.fake.onChangeState(Stomp.ActivationState.DEACTIVATING);
    client.fake.onWebSocketError(new Error('WebSocket was closed before the connection was established'));
    client.fake.onWebSocketClose({ code: 1006 });
    client.fake.onChangeState(Stomp.ActivationState.INACTIVE);
    await clock.tickAsync(1000);

    expect(client.fake.activations).to.equal(2);
    expect(clock.countTimers()).to.equal(0);
    await client.dispose();
  });

  it('dials again at boot after a first socket that closes without an error, and resolves on the next connect', async () => {
    const client = new LoopClient(options());
    const booting = client.resolve();
    await clock.tickAsync(0);

    client.fake.close();
    await clock.tickAsync(20);
    expect(client.fake.activations).to.equal(2);

    client.fake.connect();
    await booting;

    expect(client.Connected).to.equal(true);
    await client.dispose();
  });

  it('hands stompjs reconnectDelay 0, so its own fixed-delay loop never runs', async () => {
    const client = await booted();

    expect(client.fake.reconnectDelay).to.equal(0);
    await client.dispose();
  });

  for (const value of [0, -5, Number.NaN, '60000']) {
    it(`rejects resolve() for an options.maxReconnectDelay that is not a positive number: ${typeof value === 'string' ? `'${value}'` : String(value)}`, async () => {
      const client = new LoopClient(options({ options: { maxReconnectDelay: value } }));

      await clock.tickAsync(0);
      let error: unknown;
      await client.resolve().catch((err: unknown) => {
        error = err;
      });

      expect(error).to.be.instanceOf(InvalidArgument);
      expect((error as Error).message).to.contain('options.maxReconnectDelay');
    });
  }

  for (const reconnectDelay of [20, 0]) {
    it(`a late close of a client whose boot failed does not touch the next resolve() ( reconnectDelay ${reconnectDelay} )`, async () => {
      const client = new LoopClient(options({ reconnectDelay }));
      const first = client.resolve().catch((err: unknown) => err);
      await clock.tickAsync(0);
      const old = client.fake;
      old.onStompError({ headers: { message: 'login refused' }, body: '' });
      expect(await first).to.be.instanceOf(UnexpectedServerError);

      const retry = client.resolve().then(
        () => 'resolved',
        (err: unknown) => err,
      );
      await clock.tickAsync(0);
      // stompjs reports the refused socket's close in a later macrotask, after the caller has already retried
      old.onWebSocketClose({ code: 1000 });
      await clock.tickAsync(1000);

      expect(client.fake).to.not.equal(old);
      expect({ activations: client.fake.activations, active: client.fake.active }).to.deep.equal({ activations: 1, active: true });
      client.fake.connect();
      expect(await retry).to.equal('resolved');
      expect(client.warned('Reconnect attempt')).to.have.length(0);
      await client.dispose();
    });
  }

  it('with reconnectDelay 0 a first socket that closes without an error rejects resolve()', async () => {
    const client = new LoopClient(options({ reconnectDelay: 0 }));
    const booting = client.resolve().catch((err: unknown) => err);
    await clock.tickAsync(0);

    client.fake.close();
    const error = await booting;

    expect(error).to.be.instanceOf(UnexpectedServerError);
    expect((error as Error).message).to.contain('the websocket closed');
    await client.dispose();
  });
});
