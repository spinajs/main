import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { QueryContext } from '@spinajs/orm';

import { MySqlOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

type QueryCallback = (err: Error | null, rows: unknown[]) => void;

/** A `mysql2` PoolConnection stand-in that records its statements and how it went back to the pool. */
class FakePoolConnection {
  public statements: string[] = [];
  public released = 0;
  public destroyed = 0;

  /** `failing` names the lifecycle steps ('commit', 'rollback') that fail. */
  constructor(private readonly failing: ReadonlySet<string>) {}

  public query(stmt: string, paramsOrCb: unknown, cb?: QueryCallback) {
    const callback = typeof paramsOrCb === 'function' ? (paramsOrCb as QueryCallback) : cb;
    this.statements.push(stmt);
    callback?.(null, []);
  }

  public beginTransaction(cb: (err?: unknown) => void) {
    cb();
  }

  public commit(cb: (err?: unknown) => void) {
    cb(this.failing.has('commit') ? new Error('commit failed') : undefined);
  }

  public rollback(cb: (err?: unknown) => void) {
    cb(this.failing.has('rollback') ? new Error('rollback failed') : undefined);
  }

  public release() {
    this.released++;
  }

  public destroy() {
    this.destroyed++;
  }
}

class FakePool {
  public handedOut: FakePoolConnection[] = [];
  public failing = new Set<string>();

  public getConnection(cb: (err: unknown, connection: FakePoolConnection) => void) {
    const connection = new FakePoolConnection(this.failing);
    this.handedOut.push(connection);
    cb(null, connection);
  }
}

class TestableMySqlDriver extends MySqlOrmDriver {
  public FakePool = new FakePool();

  constructor() {
    super({ Driver: 'orm-driver-mysql', Name: 'mysql-ended-unit' });
    Object.assign(this, {
      Pool: this.FakePool,
      Log: {
        timeStart: () => undefined,
        timeEnd: () => 0,
        write: () => Promise.resolve(),
        trace: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    });
  }
}

describe('MySQL transaction end', () => {
  // orm marks every ended transaction; orm-mysql restores autocommit only once COMMIT or ROLLBACK answered
  it('destroys the connection, never restoring autocommit, when COMMIT fails and so does the ROLLBACK after it', async () => {
    const driver = new TestableMySqlDriver();
    driver.FakePool.failing.add('commit').add('rollback');

    await expect(driver.transaction(async () => 'the work')).to.be.rejectedWith('commit failed');

    const [connection] = driver.FakePool.handedOut;
    expect(connection.statements).to.deep.equal(['SET autocommit = 0']);
    expect([connection.released, connection.destroyed]).to.deep.equal([0, 1]);
  });

  it('destroys the connection, never restoring autocommit, when ROLLBACK fails', async () => {
    const driver = new TestableMySqlDriver();
    driver.FakePool.failing.add('rollback');

    await expect(
      driver.transaction(async () => {
        throw new Error('the work failed');
      }),
    ).to.be.rejectedWith('the work failed');

    const [connection] = driver.FakePool.handedOut;
    expect(connection.statements).to.deep.equal(['SET autocommit = 0']);
    expect([connection.released, connection.destroyed]).to.deep.equal([0, 1]);
  });

  it('restores autocommit and pools the connection after a COMMIT that answered', async () => {
    const driver = new TestableMySqlDriver();

    await driver.transaction(async () => 'the work');

    const [connection] = driver.FakePool.handedOut;
    expect(connection.statements).to.deep.equal(['SET autocommit = 0', 'SET autocommit = 1']);
    expect([connection.released, connection.destroyed]).to.deep.equal([1, 0]);
  });
});

describe('MySQL statement after its transaction ended', () => {
  it('runs a statement issued after its transaction ended on a connection of its own, not on the released one', async () => {
    const driver = new TestableMySqlDriver();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<unknown> = Promise.resolve();

    await driver.transaction(async () => {
      // a statement the callback forgot to await: it starts after the commit
      late = gate.then(() => driver.executeOnDb('SELECT 1', [], QueryContext.Select));
    });
    release();
    await late;

    const [transaction, own] = driver.FakePool.handedOut;
    expect(transaction.statements).to.deep.equal(['SET autocommit = 0', 'SET autocommit = 1']);
    expect(driver.FakePool.handedOut).to.have.length(2);
    expect(own.statements).to.deep.equal(['SELECT 1']);
    expect(own.released).to.equal(1);
  });

  it('retries a lost connection under a statement issued after its transaction ended, as outside any transaction', async () => {
    const driver = new TestableMySqlDriver();
    const lost = Object.assign(new Error('Connection lost: The server closed the connection.'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true });
    let retryable: boolean | undefined;
    let late: Promise<void> = Promise.resolve();

    await driver.transaction(async () => {
      late = (async () => {
        await new Promise((resolve) => setImmediate(resolve));
        retryable = Reflect.apply(Reflect.get(driver, 'isRetryableError') as (err: unknown) => boolean, driver, [lost]);
      })();
    });
    await late;

    expect(retryable).to.equal(true);
  });
});
