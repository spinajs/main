/* eslint-disable prettier/prettier */
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import * as sinon from 'sinon';
import { backoffDelay, ConnectionState, isRetryableErrorCode } from '../src/resilience.js';
import { OrmDriver } from '../src/driver.js';
import { ISupportedFeature, ITransactionContext, ITransactionOptions } from '../src/interfaces.js';
import { Builder } from '../src/builders.js';
import { WriteOutcomeUnknown } from '../src/exceptions.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

class FakeResilientDriver extends OrmDriver {
  public connectCalls = 0;
  public attempts = 0;
  public failTimes = 0;
  public failCode = 'ECONNRESET';
  public pingResult = true;

  /** Every state the driver passed through, in order. */
  public states: ConnectionState[] = [];

  public execute(_builder: Builder<any>): Promise<any> {
    return Promise.resolve([]);
  }

  public async ping(): Promise<boolean> {
    return this.pingResult;
  }

  public async connect(): Promise<OrmDriver> {
    this.connectCalls++;
    return this;
  }

  public async disconnect(): Promise<OrmDriver> {
    this.Lifecycle.setState(ConnectionState.Disconnected);
    return this;
  }

  public supportedFeatures(): ISupportedFeature {
    return { events: false, insertReturning: false };
  }

  public run() {
    return this.Lifecycle.withReconnect(async () => {
      this.attempts++;
      if (this.attempts <= this.failTimes) {
        const err: any = new Error('transport down');
        err.code = this.failCode;
        throw err;
      }
      return 'ok';
    });
  }

  public expose() {
    return { setState: (s: ConnectionState) => this.Lifecycle.setState(s) };
  }

  protected async _begin(_options?: ITransactionOptions): Promise<ITransactionContext> {
    return { depth: 0 };
  }

  protected async _commit(_ctx: ITransactionContext): Promise<void> {
    // no-op
  }

  protected async _rollback(_ctx: ITransactionContext): Promise<void> {
    // no-op
  }

  protected async _savepoint(_ctx: ITransactionContext, _name: string): Promise<void> {
    // no-op
  }

  protected async _releaseSavepoint(_ctx: ITransactionContext, _name: string): Promise<void> {
    // no-op
  }

  protected async _rollbackToSavepoint(_ctx: ITransactionContext, _name: string): Promise<void> {
    // no-op
  }

  protected async _dispose(_ctx: ITransactionContext): Promise<void> {
    // no-op
  }
}

function driver(options: any = {}) {
  const d = new FakeResilientDriver({
    Driver: 'fake',
    Name: 'fake',
    Resilience: { RetryDelay: 1, MaxRetryDelay: 2, MaxRetries: 3, HealthCheckInterval: 0 },
    ...options,
  } as any);
  (d as any).Log = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined, trace: () => undefined };
  const setState = d.Lifecycle.setState.bind(d.Lifecycle);
  d.Lifecycle.setState = (state: ConnectionState, lost?: boolean): void => {
    setState(state, lost);
    d.states.push(state);
  };
  return d;
}

describe('connection resilience', () => {
  it('backoffDelay doubles and clamps', () => {
    expect(backoffDelay(0, 200, 5000)).to.equal(200);
    expect(backoffDelay(1, 200, 5000)).to.equal(400);
    expect(backoffDelay(2, 200, 5000)).to.equal(800);
    expect(backoffDelay(10, 200, 5000)).to.equal(5000);
  });

  it('a driver starts disconnected', () => {
    expect(driver().Lifecycle.State).to.equal(ConnectionState.Disconnected);
  });

  it('passes a successful operation straight through without reconnecting', async () => {
    const d = driver();

    expect(await d.run()).to.equal('ok');
    expect(d.attempts).to.equal(1);
    expect(d.connectCalls).to.equal(0);
  });

  it('retries a retryable transport error and reconnects between attempts', async () => {
    const d = driver();
    d.failTimes = 2;

    expect(await d.run()).to.equal('ok');
    expect(d.attempts).to.equal(3);
    expect(d.connectCalls).to.equal(2);
  });

  it('does not retry a query error', async () => {
    const d = driver();
    d.failTimes = 5;
    d.failCode = 'ER_PARSE_ERROR';

    await expect(d.run()).to.be.rejectedWith('transport down');
    expect(d.attempts).to.equal(1);
    expect(d.connectCalls).to.equal(0);
  });

  it('does not retry inside a transaction, where the statement would be applied outside of it', async () => {
    const d = driver();
    d.failTimes = 1;

    await expect(d.transaction(() => d.run())).to.be.rejectedWith('transport down');
    expect(d.attempts).to.equal(1);
    expect(d.connectCalls).to.equal(0);
  });

  it('does not retry a write whose answer was lost, although a transport error ended it', () => {
    const lost = Object.assign(new Error('reset'), { code: 'ECONNRESET' });

    expect(driver().isRetryableError(lost)).to.equal(true);
    expect(driver().isRetryableError(new WriteOutcomeUnknown({}, 'INSERT', [], lost))).to.equal(false);
  });

  it('gives up after MaxRetries and rethrows the last error', async () => {
    const d = driver();
    d.failTimes = 99;

    await expect(d.run()).to.be.rejectedWith('transport down');
    expect(d.attempts).to.equal(4); // 1 initial + 3 retries
  });

  it('marks the driver degraded while retrying and connected once it recovers', async () => {
    const d = driver();
    d.failTimes = 1;

    await d.run();

    expect(d.states).to.include(ConnectionState.Degraded);
    expect(d.Lifecycle.State).to.equal(ConnectionState.Connected);
  });

  it('treats a lock wait timeout as a statement error, and a lost or reset connection as a transport failure', () => {
    expect(isRetryableErrorCode({ code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205 })).to.equal(false);
    expect(isRetryableErrorCode({ inner: { code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205 } })).to.equal(false);
    expect(isRetryableErrorCode({ code: 'ECONNRESET' })).to.equal(true);
    expect(isRetryableErrorCode({ inner: { code: 'PROTOCOL_CONNECTION_LOST' } })).to.equal(true);
  });

  it('surfaces a lock wait timeout on the first attempt without reconnecting or leaving Connected', async () => {
    const d = driver();
    await d.run();
    d.attempts = 0;
    d.states = [];
    d.failTimes = 99;
    d.failCode = 'ER_LOCK_WAIT_TIMEOUT';

    await expect(d.run()).to.be.rejectedWith('transport down');
    expect(d.attempts).to.equal(1);
    expect(d.connectCalls).to.equal(0);
    expect(d.states).to.deep.equal([]);
    expect(d.Lifecycle.State).to.equal(ConnectionState.Connected);
  });

  it('is Disconnected once its retries ran out, and keeps its state after a query error', async () => {
    const lost = driver();
    lost.failTimes = 99;
    await expect(lost.run()).to.be.rejectedWith('transport down');
    expect(lost.Lifecycle.State).to.equal(ConnectionState.Disconnected);

    const refused = driver();
    await refused.run();
    refused.failTimes = 99;
    refused.failCode = 'ER_PARSE_ERROR';
    await expect(refused.run()).to.be.rejectedWith('transport down');
    expect(refused.Lifecycle.State).to.equal(ConnectionState.Connected);
  });
});

describe('disconnect() while a statement or a probe runs', () => {
  const lost = () => Object.assign(new Error('transport down'), { code: 'ECONNRESET' });

  it('rejects the statement with its own error and opens nothing', async () => {
    const d = driver();
    const statement = d.Lifecycle.withReconnect(async () => {
      await d.disconnect();
      throw lost();
    });

    await expect(statement).to.be.rejectedWith('transport down');
    expect(d.connectCalls).to.equal(0);
    expect(d.Lifecycle.State).to.equal(ConnectionState.Disconnected);
  });

  it('opens nothing when it comes in the wait before a reconnect', async () => {
    const d = driver({ Resilience: { RetryDelay: 20, MaxRetries: 3, HealthCheckInterval: 0 } });
    const statement = d.Lifecycle.withReconnect(() => Promise.reject(lost()));
    await Promise.all([expect(statement).to.be.rejectedWith('transport down'), Promise.resolve().then(() => d.disconnect())]);

    expect(d.states).to.include(ConnectionState.Degraded);
    expect(d.connectCalls).to.equal(0);
    expect(d.Lifecycle.State).to.equal(ConnectionState.Disconnected);
  });

  it('stays Disconnected when the statement it waited for succeeds', async () => {
    const d = driver();
    await d.Lifecycle.withReconnect(() => d.disconnect());

    expect(d.Lifecycle.State).to.equal(ConnectionState.Disconnected);
  });

  it('opens nothing for a probe that fails after it', async () => {
    const clock = sinon.useFakeTimers();
    try {
      const d = driver({ Resilience: { HealthCheckInterval: 1000 } });
      d.ping = () => d.disconnect().then(() => false);
      d.Lifecycle.startHealthCheck();
      await clock.tickAsync(1000);
      d.Lifecycle.stopHealthCheck();

      expect(d.connectCalls).to.equal(0);
      expect(d.Lifecycle.State).to.equal(ConnectionState.Disconnected);
    } finally {
      clock.restore();
    }
  });

  it('ends the retries when it comes during a reconnect that fails', async () => {
    const d = driver();
    d.connect = async () => {
      d.connectCalls++;
      await d.disconnect();
      throw lost();
    };

    await expect(d.Lifecycle.withReconnect(() => Promise.reject(lost()))).to.be.rejectedWith('transport down');
    expect(d.connectCalls).to.equal(1);
    expect(d.Lifecycle.State).to.equal(ConnectionState.Disconnected);
  });

  it('lets a later statement reconnect only after a new connect()', async () => {
    const d = driver();
    await d.disconnect();
    d.failTimes = 2;

    await expect(d.run()).to.be.rejectedWith('transport down');
    expect(d.connectCalls).to.equal(0);

    // an engine's connect() records Connected
    d.expose().setState(ConnectionState.Connected);
    expect(await d.run()).to.equal('ok');
    expect(d.connectCalls).to.equal(1);
  });

  it('is told apart from retries that ran out: the next statement reconnects after those', async () => {
    const d = driver();
    d.failTimes = 5; // 4 of the first statement, 1 of the second

    await expect(d.run()).to.be.rejectedWith('transport down');
    expect(await d.run()).to.equal('ok');
  });
});

describe('a connection that several statements lost', () => {
  const lost = () => Object.assign(new Error('transport down'), { code: 'ECONNRESET' });
  let d: FakeResilientDriver;
  let up: boolean;
  const statement = () => d.Lifecycle.withReconnect(() => (up ? Promise.resolve('ok') : Promise.reject(lost())));

  beforeEach(() => {
    d = driver();
    up = false;
    d.connect = async () => {
      d.connectCalls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      up = true;
      return d;
    };
  });

  it('is opened once for all of them', async () => {
    expect(await Promise.all([statement(), statement(), statement()])).to.deep.equal(['ok', 'ok', 'ok']);
    expect(d.connectCalls).to.equal(1);
  });

  it('is not opened again for a statement that learns of the loss after the reconnect', async () => {
    let fail: (err: Error) => void = () => undefined;
    let attempts = 0;
    const late = d.Lifecycle.withReconnect(() => (attempts++ === 0 ? new Promise<string>((_resolve, reject) => (fail = reject)) : Promise.resolve('ok')));
    await statement();
    fail(lost());

    expect(await late).to.equal('ok');
    expect(d.connectCalls).to.equal(1);
  });

  it('stays Connected when a statement that learns of the loss after the reconnect then fails on its own', async () => {
    d.connect = async () => {
      up = true;
      d.Lifecycle.setState(ConnectionState.Connected);
      return d;
    };
    let fail: (err: Error) => void = () => undefined;
    let attempts = 0;
    const late = d.Lifecycle.withReconnect(() => (attempts++ === 0 ? new Promise<string>((_resolve, reject) => (fail = reject)) : Promise.reject(new Error('duplicate key'))));
    await statement();
    fail(lost());

    await expect(late).to.be.rejectedWith('duplicate key');
    expect(d.Lifecycle.State).to.equal(ConnectionState.Connected);
  });

  it('is opened again when it is lost once more', async () => {
    await statement();
    up = false;

    expect(await statement()).to.equal('ok');
    expect(d.connectCalls).to.equal(2);
  });

  it('is tried again after a reconnect that failed for all of them', async () => {
    d.connect = async () => {
      d.connectCalls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (d.connectCalls === 1) throw lost();
      up = true;
      return d;
    };

    expect(await Promise.all([statement(), statement()])).to.deep.equal(['ok', 'ok']);
    expect(d.connectCalls).to.equal(2);
  });

  it('is left alone by a probe that began before the reconnect', async () => {
    const clock = sinon.useFakeTimers();
    try {
      d = driver({ Resilience: { RetryDelay: 1, MaxRetries: 3, HealthCheckInterval: 1000 } });
      d.ping = async () => {
        await d.run();
        return false;
      };
      d.failTimes = 1;
      d.Lifecycle.startHealthCheck();
      await clock.tickAsync(1500);
      d.Lifecycle.stopHealthCheck();

      expect(d.connectCalls).to.equal(1);
      expect(d.Lifecycle.State).to.equal(ConnectionState.Connected);
    } finally {
      clock.restore();
    }
  });
});

describe('periodic health check', () => {
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    clock = sinon.useFakeTimers();
  });

  afterEach(() => {
    clock.restore();
  });

  it('does not schedule anything when the interval is 0', () => {
    const d = driver({ Resilience: { HealthCheckInterval: 0 } });
    d.Lifecycle.startHealthCheck();

    expect(Reflect.get(d.Lifecycle, '_healthCheckTimer')).to.equal(null);
    d.Lifecycle.stopHealthCheck();
  });

  it('flips to degraded when a probe fails and back to connected when it recovers', async () => {
    const d = driver({ Resilience: { HealthCheckInterval: 1000, MaxRetries: 0, RetryDelay: 1, MaxRetryDelay: 1 } });
    d.expose().setState(ConnectionState.Connected);
    d.Lifecycle.startHealthCheck();

    d.pingResult = false;
    await clock.tickAsync(1000);
    expect(d.Lifecycle.State).to.equal(ConnectionState.Degraded);

    d.pingResult = true;
    await clock.tickAsync(1000);
    expect(d.Lifecycle.State).to.equal(ConnectionState.Connected);

    d.Lifecycle.stopHealthCheck();
  });

  it('starting twice does not create a second timer', () => {
    const d = driver({ Resilience: { HealthCheckInterval: 1000 } });
    d.Lifecycle.startHealthCheck();
    const first = Reflect.get(d.Lifecycle, '_healthCheckTimer');
    d.Lifecycle.startHealthCheck();

    expect(Reflect.get(d.Lifecycle, '_healthCheckTimer')).to.equal(first);
    d.Lifecycle.stopHealthCheck();
  });

  it('stopHealthCheck clears the timer and is safe to call twice', () => {
    const d = driver({ Resilience: { HealthCheckInterval: 1000 } });
    d.Lifecycle.startHealthCheck();
    d.Lifecycle.stopHealthCheck();
    d.Lifecycle.stopHealthCheck();

    expect(Reflect.get(d.Lifecycle, '_healthCheckTimer')).to.equal(null);
  });
});
