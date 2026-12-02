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
  /** While set, deactivate() waits for release(): the socket it closes has not reported its close yet. */
  public holdDeactivate = false;
  public release: () => void = () => undefined;

  constructor(config: Stomp.StompConfig) {
    this.connectionTimeout = config.connectionTimeout ?? 0;
    this.reconnectDelay = config.reconnectDelay ?? 0;
    // stompjs assigns its config onto the client
    if (config.onChangeState) this.onChangeState = config.onChangeState;
  }

  public activate(): void {
    this.active = true;
    this.activations++;
    this.onChangeState(Stomp.ActivationState.ACTIVE);
  }

  public async deactivate(): Promise<void> {
    const wasActive = this.active;
    this.active = false;
    this.connected = false;
    if (!wasActive) {
      await Promise.resolve();
      return;
    }
    this.onChangeState(Stomp.ActivationState.DEACTIVATING);
    await (this.holdDeactivate ? new Promise<void>((resolve) => (this.release = resolve)) : Promise.resolve());
    this.onChangeState(Stomp.ActivationState.INACTIVE);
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
  /** Makes the "Reconnect attempt ... failed" warning throw, as a broken log target would. */
  public retryLogThrows = false;

  constructor(options: IQueueConnectionOptions) {
    super(options);
    const at =
      (level: string) =>
      (...args: unknown[]): void => {
        this.calls.push([level, ...args]);
        if (this.retryLogThrows && level === 'warn' && typeof args[1] === 'string' && args[1].startsWith('Reconnect attempt')) {
          throw new Error('log target is down');
        }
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

  it('starts the first reconnect attempt at once after a connection that lived at least reconnectDelay', async () => {
    const client = await booted();
    await clock.tickAsync(20);
    client.fake.close();
    await clock.tickAsync(0);

    expect(client.fake.activations).to.equal(2);
    await client.dispose();
  });

  it('waits one backoff before it dials again when the connection was dropped right after it connected', async () => {
    const client = await booted();
    client.fake.close();
    await clock.tickAsync(0);
    expect(client.fake.activations).to.equal(1);
    await clock.tickAsync(19);
    expect(client.fake.activations).to.equal(1);
    await clock.tickAsync(1);
    expect(client.fake.activations).to.equal(2);

    client.fake.connect();
    await clock.tickAsync(0);
    client.fake.close();
    await clock.tickAsync(19);
    expect(client.fake.activations).to.equal(2);
    await clock.tickAsync(1);
    expect(client.fake.activations).to.equal(3);
    expect(client.warned('Reconnect attempt')).to.have.length(2);
    await client.dispose();
  });

  it('waits reconnectDelay * 2^(n-1) between failed attempts, capped at options.maxReconnectDelay', async () => {
    const client = await booted();
    await clock.tickAsync(20);
    client.fake.close();
    await clock.tickAsync(0);

    const gaps = [await failAndWait(client), await failAndWait(client), await failAndWait(client), await failAndWait(client)];

    expect(gaps).to.deep.equal([20, 40, 80, 80]);
    expect(client.warned('Reconnect attempt')).to.have.length(4);
    await client.dispose();
  });

  it('starts over at reconnectDelay after a successful reconnect', async () => {
    const client = await booted();
    await clock.tickAsync(20);
    client.fake.close();
    await clock.tickAsync(0);
    await failAndWait(client);
    await failAndWait(client);
    client.fake.connect();
    await clock.tickAsync(0);
    expect(client.Connected).to.equal(true);

    await clock.tickAsync(20);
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
    await clock.tickAsync(20);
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
    await clock.tickAsync(20);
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

  it('calls options.onChangeState with the stompjs client that changed state as this, also for a client whose boot failed', async () => {
    const seen: Array<[unknown, Stomp.ActivationState]> = [];
    const onChangeState = function (this: unknown, state: Stomp.ActivationState): void {
      seen.push([this, state]);
    };
    const client = new LoopClient(options({ options: { maxReconnectDelay: 80, onChangeState } }));
    const first = client.resolve().catch((err: unknown) => err);
    await clock.tickAsync(0);
    const old = client.fake;
    old.onStompError({ headers: { message: 'login refused' }, body: '' });
    expect(await first).to.be.instanceOf(UnexpectedServerError);

    const retry = client.resolve();
    await clock.tickAsync(0);
    // stompjs reports INACTIVE once the refused socket has closed, which can be after the caller retried
    old.onChangeState(Stomp.ActivationState.INACTIVE);
    client.fake.connect();
    await retry;
    const current = client.fake;
    await client.dispose();

    const { ACTIVE, DEACTIVATING, INACTIVE } = Stomp.ActivationState;
    expect(seen.map(([self, state]) => [self === old ? 'old' : self === current ? 'new' : 'other', state])).to.deep.equal([
      ['old', ACTIVE],
      ['old', DEACTIVATING],
      ['old', INACTIVE],
      ['new', ACTIVE],
      ['old', INACTIVE],
      ['new', DEACTIVATING],
      ['new', INACTIVE],
    ]);
  });

  it('retries a reconnect attempt the broker refuses with an ERROR frame after the backoff, and a late close of its socket does not fail the next attempt', async () => {
    const client = await booted();
    await clock.tickAsync(20);
    client.fake.close();
    await clock.tickAsync(0);
    expect(client.fake.activations).to.equal(2);

    client.fake.holdDeactivate = true;
    client.fake.onStompError({ headers: { message: 'subscription refused' }, body: '' });
    await clock.tickAsync(20);
    // the next attempt is current, but it waits for the refused socket to close before it activates
    expect(client.fake.activations).to.equal(2);

    client.fake.holdDeactivate = false;
    client.fake.close();
    client.fake.release();
    await clock.tickAsync(0);

    expect(client.fake.activations).to.equal(3);
    const warned = client.warned('Reconnect attempt');
    expect(warned).to.have.length(1);
    expect(warned[0][1]).to.include({ attempt: 1, delay: 20 });
    expect((warned[0][1] as { reason: string }).reason).to.contain('subscription refused');
    await client.dispose();
  });

  for (const [random, gap] of [
    [0, 10],
    [0.95, 29],
  ] as const) {
    it(`spreads the wait with jitter: Math.random ${random} makes the first gap ${gap}ms`, async () => {
      (Math.random as sinon.SinonStub).returns(random);
      const client = await booted();
      await clock.tickAsync(20);
      client.fake.close();
      await clock.tickAsync(0);

      expect(await failAndWait(client)).to.equal(gap);
      await client.dispose();
    });
  }

  it('raises an options.maxReconnectDelay below reconnectDelay to reconnectDelay', async () => {
    const client = await booted({ options: { maxReconnectDelay: 5 } });
    await clock.tickAsync(20);
    client.fake.close();
    await clock.tickAsync(0);

    const gaps = [await failAndWait(client), await failAndWait(client), await failAndWait(client)];

    expect(gaps).to.deep.equal([20, 20, 20]);
    await client.dispose();
  });

  it('keeps the loop going when the warning about a failed attempt throws', async () => {
    const client = await booted();
    client.retryLogThrows = true;
    await clock.tickAsync(20);
    client.fake.close();
    await clock.tickAsync(0);

    const gaps = [await failAndWait(client), await failAndWait(client)];

    expect(gaps).to.deep.equal([20, 40]);
    await client.dispose();
  });

  it('resolves a whenReady() that waits during the loop on the reconnect', async () => {
    const client = await booted();
    await clock.tickAsync(20);
    client.fake.close();
    await clock.tickAsync(0);
    let ready = false;
    const waiting = client.whenReady().then(() => (ready = true));

    await failAndWait(client);
    expect(ready).to.equal(false);
    client.fake.connect();
    await waiting;

    expect(ready).to.equal(true);
    await client.dispose();
  });

  it('does not see an extender deactivating stompjs in the wait after a short-lived connection: the attempt still starts', async () => {
    const client = await booted();
    client.fake.close();
    await clock.tickAsync(5);
    // the one gap in which stompjs is still ACTIVE between a drop and the next dial
    expect(client.fake.active).to.equal(true);

    await client.fake.deactivate();
    await clock.tickAsync(14);
    expect(client.fake.activations).to.equal(1);
    await clock.tickAsync(1);

    expect(client.fake.activations).to.equal(2);
    await client.dispose();
  });

  it('rejects resolve() when an extender deactivates stompjs during the boot', async () => {
    const client = new LoopClient(options());
    const booting = client.resolve().catch((err: unknown) => err);
    await clock.tickAsync(0);

    await client.fake.deactivate();
    const error = await booting;

    expect(error).to.be.instanceOf(UnexpectedServerError);
    expect((error as Error).message).to.equal('Queue connection loop was deactivated before it connected');
    await client.dispose();
  });
});
