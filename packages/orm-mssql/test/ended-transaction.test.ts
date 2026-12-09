/**
 * Pins what SQL Server does with work issued after its transaction ended: `mssql` refuses a request on a finished
 * `Transaction` (ENOTBEGUN), so it reaches no other request's transaction and commits nothing on its own. The stand-in
 * transaction answers as `mssql` 9.3.2 does (`lib/base/transaction.js` `_acquire`); the live check is
 * `ended-transactionServer.test.ts`.
 */
import { QueryContext, OrmException } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import mssql from 'mssql';

import { MsSqlOrmDriver } from '../src/index.js';

const expect = chai.expect;

class FakeTransaction {
  public state: 'new' | 'open' | 'done' = 'new';

  constructor(private readonly statements: string[]) {}

  public begin(): Promise<void> {
    this.state = 'open';
    return Promise.resolve();
  }

  public commit(): Promise<void> {
    this.state = 'done';
    return Promise.resolve();
  }

  public rollback(): Promise<void> {
    this.state = 'done';
    return Promise.resolve();
  }

  public request() {
    return {
      input: () => undefined,
      query: (sql: string) => {
        if (this.state !== 'open') return Promise.reject(new mssql.TransactionError('Transaction has not begun. Call begin() first.', 'ENOTBEGUN'));
        this.statements.push(sql);
        return Promise.resolve({ recordset: [], rowsAffected: [0] });
      },
    };
  }
}

/** Records what runs in a transaction and what runs on the pool outside one. */
class FakePool {
  public inTransaction: string[] = [];
  public onPool: string[] = [];
  public transactions = 0;

  public transaction() {
    this.transactions++;
    return new FakeTransaction(this.inTransaction);
  }

  public request() {
    return {
      input: () => undefined,
      query: (sql: string) => {
        this.onPool.push(sql);
        return Promise.resolve({ recordset: [], rowsAffected: [0] });
      },
    };
  }
}

function fakeDriver() {
  const pool = new FakePool();
  const driver = new MsSqlOrmDriver({ Driver: 'orm-driver-mssql', Name: 'mssql-ended-unit' });
  Object.assign(driver, { _connectionPool: pool, Log: { timeStart: () => undefined, timeEnd: () => 0, trace: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined } });
  return { driver, pool };
}

/** Runs `late` from the transaction's async context once the transaction ended, and settles to its error or undefined. */
async function afterTheEnd(driver: MsSqlOrmDriver, late: () => Promise<unknown>): Promise<unknown> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let outcome: Promise<unknown> = Promise.resolve();
  await driver.transaction(async () => {
    // forgotten await: it starts after the commit
    outcome = gate.then(late).then(
      () => undefined,
      (err: unknown) => err,
    );
  });
  release();
  return outcome;
}

describe('mssql work issued after its transaction ended', () => {
  it('refuses a statement, which reaches neither the pool nor another transaction', async () => {
    const { driver, pool } = fakeDriver();

    const refused = await afterTheEnd(driver, () => driver.executeOnDb('SELECT 1', [], QueryContext.Select));

    expect(refused).to.be.instanceOf(OrmException);
    expect(refused).to.have.nested.property('inner.code', 'ENOTBEGUN');
    expect([pool.inTransaction, pool.onPool]).to.deep.equal([[], []]);
  });

  it('refuses a nested transaction instead of opening one of its own', async () => {
    const { driver, pool } = fakeDriver();

    const refused = (await afterTheEnd(driver, () => driver.transaction(() => driver.executeOnDb('SELECT 2', [], QueryContext.Select)))) as { code?: unknown } | undefined;

    expect(refused?.code).to.equal('ENOTBEGUN');
    expect(pool.transactions).to.equal(1);
    expect([pool.inTransaction, pool.onPool]).to.deep.equal([[], []]);
  });
});
