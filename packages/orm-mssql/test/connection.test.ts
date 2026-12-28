import 'mocha';
import { expect } from 'chai';

import { ConnectionState, QueryContext } from '@spinajs/orm';
import { noop } from '@spinajs/util';
import mssql from 'mssql';

import { MsSqlOrmDriver } from '../src/index.js';

class ProbeDriver extends MsSqlOrmDriver {
  public probe() {
    return this.connectionConfig();
  }

  public probeDedicated() {
    return this.dedicatedPoolConfig();
  }

  public get pool() {
    return this._connectionPool;
  }
}

describe('mssql connection configuration', () => {
  it('binds and decodes datetimes as UTC', () => {
    const config = new ProbeDriver({ Driver: 'orm-driver-mssql', Name: 'x', Host: 'h', Database: 'd' }).probe();

    expect(config.options?.useUTC).to.eq(true);
  });

  it('validates the server certificate unless TrustServerCertificate turns it off', () => {
    const trust = (Options?: Record<string, unknown>) => new ProbeDriver({ Driver: 'orm-driver-mssql', Name: 'x', Host: 'h', Database: 'd', Options }).probe().options?.trustServerCertificate;

    expect([trust(), trust({ Schema: 'dbo' }), trust({ TrustServerCertificate: true })]).to.deep.eq([false, false, true]);
  });
});

describe('mssql dedicated lock pool configuration', () => {
  it('is the connection config with exactly one connection, so a session-owned lock stays on it', () => {
    const driver = new ProbeDriver({ Driver: 'orm-driver-mssql', Name: 'x', Host: 'h', Database: 'd', Pool: { Max: 8, Min: 0 } });
    const config = driver.probeDedicated();

    expect(config.database).to.eq('d');
    expect(config.pool).to.include({ min: 1, max: 1 });
  });
});

describe('mssql reconnect', () => {
  const proto = mssql.ConnectionPool.prototype;
  const opened: mssql.ConnectionPool[] = [];
  const closed: mssql.ConnectionPool[] = [];
  let refuse: string | undefined;

  beforeEach(() => {
    opened.length = 0;
    closed.length = 0;
    refuse = undefined;
    Object.assign(proto, {
      connect(this: mssql.ConnectionPool) {
        if (refuse === 'connect') return Promise.reject(new Error('refused'));
        opened.push(this);
        return Promise.resolve(this);
      },
      close(this: mssql.ConnectionPool) {
        closed.push(this);
        return Promise.resolve();
      },
      request: () => ({ query: () => (refuse === 'USE' ? Promise.reject(new Error('refused')) : Promise.resolve({ recordset: [], rowsAffected: [0] })) }),
    });
  });

  afterEach(() => {
    // the stubs shadow the methods of mssql's base class
    for (const name of ['connect', 'close', 'request']) Reflect.deleteProperty(proto, name);
  });

  const created = () => {
    const driver = new ProbeDriver({ Driver: 'orm-driver-mssql', Name: 'x', Host: 'h', Database: 'd' });
    Object.assign(driver, { Log: { info: noop, debug: noop } });
    return driver;
  };

  const connected = async () => {
    const driver = created();
    await driver.connect();
    return driver;
  };

  it('closes the pool it replaces', async () => {
    const driver = await connected();
    await driver.connect();

    expect(opened).to.have.length(2);
    expect(closed).to.deep.eq([opened[0]]);
    expect(driver.pool).to.eq(opened[1]);
  });

  it('leaves the replaced pool open until its transactions are done', async function () {
    this.timeout(10_000);
    const driver = await connected();
    let used = 1;
    // a pool with one borrowed connection, as an open transaction holds it
    Object.assign(opened[0], { _connected: true, pool: { numUsed: () => used, numPendingAcquires: () => 0 } });

    await driver.connect();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(closed).to.deep.eq([]);

    used = 0;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(closed).to.deep.eq([opened[0]]);
  });

  it('keeps the pool it has when the server still refuses', async () => {
    const driver = await connected();
    refuse = 'connect';
    const error: unknown = await driver.connect().catch((err: unknown) => err);

    expect(error).to.have.property('message', 'refused');
    expect(driver.pool).to.eq(opened[0]);
    expect(closed).to.not.include(opened[0]);
  });

  it('closes a new pool that cannot use the database', async () => {
    const driver = await connected();
    refuse = 'USE';
    const error: unknown = await driver.connect().catch((err: unknown) => err);

    expect(error).to.be.instanceOf(Error);
    expect(driver.pool).to.eq(opened[0]);
    expect(closed).to.deep.eq([opened[1]]);
  });

  it('opens no pool for a health probe that is under way when it is disconnected', async () => {
    const driver = await connected();
    expect(driver.Lifecycle.State).to.eq(ConnectionState.Connected);
    driver.Options.Resilience = { HealthCheckInterval: 1 };
    const probed = new Promise<void>((resolve) => {
      driver.ping = async () => {
        await driver.disconnect();
        resolve();
        return false;
      };
    });

    driver.Lifecycle.startHealthCheck();
    await probed;
    await new Promise((resolve) => setImmediate(resolve));

    expect(opened).to.have.length(1);
    expect(driver.Lifecycle.State).to.eq(ConnectionState.Disconnected);
  });

  it('opens a connection added at run time with its first statement', async () => {
    const driver = created();
    Object.assign(proto, { request: () => ({ input: () => undefined, query: () => Promise.resolve({ recordset: [{ ok: 1 }], rowsAffected: [1] }) }) });
    driver.Lifecycle.deferConnect();

    expect(await driver.executeOnDb('SELECT 1 AS ok', [], QueryContext.Select)).to.deep.eq([{ ok: 1 }]);
    expect(opened).to.have.length(1);
  });
});
