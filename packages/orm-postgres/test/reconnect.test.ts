import 'mocha';
import { EventEmitter } from 'node:events';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import pg from 'pg';
import { ConnectionState } from '@spinajs/orm';
import { noop } from '@spinajs/util';

import { PostgresOrmDriver } from '../src/index.js';

chai.use(chaiAsPromised);

/** What a real `pg.Pool` needs of its client, without a socket. */
class FakeClient extends EventEmitter {
  public static Connect: (done: (err?: Error) => void) => void;
  public static Open = 0;

  public connect(done: (err?: Error) => void): void {
    FakeClient.Open++;
    FakeClient.Connect(done);
  }

  public ref = noop;
  public unref = noop;

  public end(done?: () => void): Promise<void> {
    FakeClient.Open--;
    setImmediate(() => {
      this.emit('end');
      done?.();
    });
    return Promise.resolve();
  }
}

class ProbeDriver extends PostgresOrmDriver {
  public get CurrentPool(): pg.Pool | null {
    return this.Pool;
  }

  protected poolConfig(): pg.PoolConfig {
    return { ...super.poolConfig(), Client: FakeClient as unknown as pg.PoolConfig['Client'] };
  }
}

describe('postgres reconnect', () => {
  let driver: ProbeDriver;
  let first: pg.Pool;

  const createDriver = () => {
    const created = new ProbeDriver({ Driver: 'orm-driver-postgres', Name: 'x', Host: 'h', Database: 'd', Pool: { Max: 1 } });
    Object.assign(created, { Log: { info: noop, debug: noop, warn: noop } });
    return created;
  };

  beforeEach(async () => {
    FakeClient.Open = 0;
    FakeClient.Connect = (done) => setImmediate(done);
    driver = createDriver();
    await driver.connect();
    first = driver.CurrentPool!;
  });

  afterEach(() => driver.disconnect());

  const ended = async (pool: pg.Pool) => {
    while (!pool.ended) await new Promise((resolve) => setTimeout(resolve, 5));
  };

  it('opens the new pool while a transaction still holds a client of the old one', async () => {
    const held = await first.connect();

    await driver.connect();
    (await driver.CurrentPool!.connect()).release();
    expect(driver.CurrentPool).to.not.eq(first);
    expect(first.ended).to.eq(false);

    held.release();
    await ended(first);
  });

  it('serves who already waits for a client of the old pool before it ends that pool', async () => {
    const held = await first.connect();
    const waiting = first.connect();

    await driver.connect();
    held.release();
    (await waiting).release();
    await ended(first);
  });

  it('keeps the pool it has when the server refuses the new one', async () => {
    FakeClient.Connect = (done) => done(new Error('refused'));

    await expect(driver.connect()).to.be.rejectedWith('refused');
    expect(driver.CurrentPool).to.eq(first);
    expect(first.ending).to.eq(false);
  });

  it('leaves no pool behind when it is disconnected before the new one is open', async () => {
    let proven: () => void = noop;
    FakeClient.Connect = (done) => (proven = done);
    const connect = driver.connect();
    await new Promise((resolve) => setImmediate(resolve));

    await driver.disconnect();
    proven();

    await expect(connect).to.be.rejectedWith('disconnected');
    expect(FakeClient.Open).to.eq(0);
    expect(driver.CurrentPool).to.eq(null);
    expect(driver.Lifecycle.State).to.eq(ConnectionState.Disconnected);
  });

  it('leaves no pool behind when it is disconnected before its first one is open', async () => {
    const unopened = createDriver();
    await driver.disconnect();
    const connect = unopened.connect();

    await unopened.disconnect();

    await expect(connect).to.be.rejectedWith('disconnected');
    expect(FakeClient.Open).to.eq(0);
    expect(unopened.CurrentPool).to.eq(null);
    expect(unopened.Lifecycle.State).to.eq(ConnectionState.Disconnected);
  });
});
