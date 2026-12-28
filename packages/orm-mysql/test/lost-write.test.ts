import { InvalidArgument } from '@spinajs/exceptions';
import { OrmDriver, OrmException, QueryContext, WriteOutcomeUnknown } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import * as mysql from 'mysql2';
import { AddressInfo, Server, Socket } from 'net';

import { MySqlOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

type Callback = (err: Error | null, results?: unknown) => void;

const LOST = Object.assign(new Error('Connection lost: The server closed the connection.'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true });
const RESET = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -104, syscall: 'read' });
const READ_ONLY = Object.assign(new Error('running with the --read-only option'), { code: 'ER_OPTION_PREVENTS_STATEMENT', errno: 1290, sqlState: 'HY000' });

const SILENT = { info: () => undefined, warn: () => undefined, debug: () => undefined, trace: () => undefined, error: () => undefined };

/** The driver on a fake pool: each acquire and each statement takes the next outcome, then succeeds. */
class StandInDriver extends MySqlOrmDriver {
  public readonly sent: string[] = [];
  public reconnects = 0;

  constructor(outcomes: { acquire?: Error[]; statement?: Error[] }) {
    super({ Driver: 'orm-driver-mysql', Name: 'mysql-lost-write', Resilience: { RetryDelay: 1 } });
    const { acquire = [], statement = [] } = outcomes;
    const connection = {
      query: (sql: string, _params: unknown, cb: Callback) => {
        this.sent.push(sql);
        const err = statement.shift();
        cb(err ?? null, err ? undefined : { affectedRows: 1, insertId: 7 });
      },
      release: () => undefined,
      destroy: () => undefined,
    };
    const pool = {
      getConnection: (cb: (err: Error | null, connection?: unknown) => void) => {
        const err = acquire.shift();
        cb(err ?? null, err ? undefined : connection);
      },
    };
    // the package's unit-test idiom (transaction-unit.test.ts): the pool and the log are fakes, nothing connects
    (this as unknown as { Pool: unknown }).Pool = pool;
    (this as unknown as { Log: unknown }).Log = SILENT;
  }

  public connect(): Promise<OrmDriver> {
    this.reconnects++;
    return Promise.resolve(this);
  }
}

/** The members of mysql2's server-side connection this file uses; it is not in mysql2's public typings. */
interface ServerConnection {
  stream: Socket;
  serverHandshake(options: object): void;
  on(event: string, listener: (sql: string) => void): void;
  writeOk(): void;
}

describe('MySQL statement whose connection is lost (unit)', () => {
  const UPDATE = 'UPDATE `accounts` SET `balance` = `balance` - 10';

  for (const lost of [LOST, RESET]) {
    it(`does not send a write again after ${lost.code}`, async () => {
      for (const context of [QueryContext.Insert, QueryContext.Upsert, QueryContext.Update, QueryContext.Delete, QueryContext.Schema]) {
        const driver = new StandInDriver({ statement: [lost] });

        await expect(driver.executeOnDb(UPDATE, [], context)).to.be.rejectedWith(WriteOutcomeUnknown).and.eventually.have.property('inner', lost);
        expect(driver.sent, QueryContext[context]).to.deep.equal([UPDATE]);
      }
    });
  }

  it('does not send a raw write again that runs as a select', async () => {
    for (const write of [UPDATE, `EXPLAIN ANALYZE ${UPDATE}`, `EXPLAIN FORMAT=JSON SELECT 1; ${UPDATE}`]) {
      const driver = new StandInDriver({ statement: [LOST] });

      await expect(driver.executeOnDb(write, [], QueryContext.Select)).to.be.rejectedWith(WriteOutcomeUnknown);
      expect(driver.sent).to.deep.equal([write]);
    }
  });

  it('sends a read again', async () => {
    const driver = new StandInDriver({ statement: [LOST, RESET] });

    await driver.executeOnDb('SELECT 1', [], QueryContext.Select);
    expect(driver.sent).to.deep.equal(['SELECT 1', 'SELECT 1', 'SELECT 1']);
  });

  it('sends an explain again', async () => {
    const driver = new StandInDriver({ statement: [LOST] });

    // the fake connection answers without a plan
    await expect(driver.explain('SELECT 1', [])).to.be.rejectedWith(InvalidArgument);
    expect(driver.sent).to.deep.equal(['EXPLAIN FORMAT=JSON SELECT 1', 'EXPLAIN FORMAT=JSON SELECT 1']);
  });

  it('retries a write that got no connection, so was never sent', async () => {
    const driver = new StandInDriver({ acquire: [RESET, LOST] });

    expect(await driver.executeOnDb(UPDATE, [], QueryContext.Update)).to.deep.equal({ RowsAffected: 1 });
    expect(driver.sent).to.deep.equal([UPDATE]);
    expect(driver.reconnects).to.equal(2);
  });

  it('gives a waiting caller a new connection after a reset, and sends the lost write once', async () => {
    const waiting = ['UPDATE t SET b = 1', 'UPDATE t SET b = 2', 'UPDATE t SET b = 3'];
    const received: string[] = [];
    // createServer and its wrapped net server are not in mysql2's public typings
    const server = (mysql as unknown as { createServer(): { on(event: 'connection', listener: (c: ServerConnection) => void): void; _server: Server } }).createServer();
    server.on('connection', (connection) => {
      connection.serverHandshake({ protocolVersion: 10, serverVersion: '8.0.0', connectionId: 1, statusFlags: 2, characterSet: 8, capabilityFlags: 0xffffff });
      connection.on('error', () => undefined);
      connection.on('stmt_prepare', () => connection.writeOk());
      connection.on('query', (sql) => {
        if (sql.startsWith('UPDATE')) received.push(sql);
        if (sql === UPDATE) connection.stream.resetAndDestroy();
        else connection.writeOk();
      });
    });
    await new Promise<void>((resolve) => server._server.listen(0, '127.0.0.1', resolve));

    const driver = new MySqlOrmDriver({ Driver: 'orm-driver-mysql', Name: 'mysql-lost-write', Host: '127.0.0.1', Port: (server._server.address() as AddressInfo).port, User: 'u', Password: 'p', Pool: { Max: 1 }, Resilience: { HealthCheckInterval: 0, RetryDelay: 1 } });
    (driver as unknown as { Log: unknown }).Log = SILENT;
    try {
      await driver.connect();
      const write = driver.executeOnDb(UPDATE, [], QueryContext.Update);
      const waiters = waiting.map((sql) => driver.executeOnDb(sql, [], QueryContext.Update));

      await expect(write).to.be.rejectedWith(WriteOutcomeUnknown);
      await Promise.all(waiters);
      expect(received).to.deep.equal([UPDATE, ...waiting]);
    } finally {
      await driver.disconnect();
      server._server.close();
    }
  });

  it('leaves a write the server refused to an isRetryableError() override', async () => {
    class FailoverDriver extends StandInDriver {
      public isRetryableError(err: unknown): boolean {
        return super.isRetryableError(err) || (err instanceof OrmException && err.inner === READ_ONLY);
      }
    }
    const driver = new FailoverDriver({ statement: [READ_ONLY] });

    await driver.executeOnDb(UPDATE, [], QueryContext.Update);
    expect(driver.sent).to.deep.equal([UPDATE, UPDATE]);
  });
});
