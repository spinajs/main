import { OrmDriver, OrmException, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';

import { MySqlOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

type Callback = (err: Error | null, results?: unknown) => void;

const LOST = Object.assign(new Error('Connection lost: The server closed the connection.'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true });
const RESET = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -104, syscall: 'read' });
const READ_ONLY = Object.assign(new Error('running with the --read-only option'), { code: 'ER_OPTION_PREVENTS_STATEMENT', errno: 1290, sqlState: 'HY000' });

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
    };
    const pool = {
      getConnection: (cb: (err: Error | null, connection?: unknown) => void) => {
        const err = acquire.shift();
        cb(err ?? null, err ? undefined : connection);
      },
    };
    // the package's unit-test idiom (transaction-unit.test.ts): the pool and the log are fakes, nothing connects
    (this as unknown as { Pool: unknown }).Pool = pool;
    (this as unknown as { Log: unknown }).Log = { info: () => undefined, warn: () => undefined, debug: () => undefined, trace: () => undefined, error: () => undefined };
  }

  public connect(): Promise<OrmDriver> {
    this.reconnects++;
    return Promise.resolve(this);
  }
}

describe('MySQL statement whose connection is lost (unit)', () => {
  const UPDATE = 'UPDATE `accounts` SET `balance` = `balance` - 10';

  for (const lost of [LOST, RESET]) {
    it(`does not send a write again after ${lost.code}`, async () => {
      for (const context of [QueryContext.Insert, QueryContext.Upsert, QueryContext.Update, QueryContext.Delete, QueryContext.Schema]) {
        const driver = new StandInDriver({ statement: [lost] });

        await expect(driver.executeOnDb(UPDATE, [], context)).to.be.rejectedWith(OrmException).and.eventually.have.property('inner', lost);
        expect(driver.sent, QueryContext[context]).to.deep.equal([UPDATE]);
      }
    });
  }

  it('does not send a raw write again that runs as a select', async () => {
    const driver = new StandInDriver({ statement: [LOST] });

    await expect(driver.executeOnDb(UPDATE, [], QueryContext.Select)).to.be.rejectedWith(OrmException);
    expect(driver.sent).to.deep.equal([UPDATE]);
  });

  it('sends a read again', async () => {
    const driver = new StandInDriver({ statement: [LOST, RESET] });

    await driver.executeOnDb('SELECT 1', [], QueryContext.Select);
    expect(driver.sent).to.deep.equal(['SELECT 1', 'SELECT 1', 'SELECT 1']);
  });

  it('retries a write that got no connection, so was never sent', async () => {
    const driver = new StandInDriver({ acquire: [RESET, LOST] });

    expect(await driver.executeOnDb(UPDATE, [], QueryContext.Update)).to.deep.equal({ RowsAffected: 1 });
    expect(driver.sent).to.deep.equal([UPDATE]);
    expect(driver.reconnects).to.equal(2);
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
