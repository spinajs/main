import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { QueryContext, WriteOutcomeUnknown } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import pg from 'pg';
import sinon from 'sinon';

import { PostgresOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const RESET = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
const REFUSED = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
const SHUTDOWN = Object.assign(new pg.DatabaseError('terminating connection due to administrator command', 0, 'error'), { severity: 'FATAL', code: '57P01' });
const UPDATE = 'UPDATE accounts SET balance = balance - 10';

describe('postgres statement whose connection is lost (unit)', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'pg-lost-write', Driver: 'orm-driver-postgres', Resilience: { RetryDelay: 1 } }]);
    sinon.stub(driver, 'connect').resolves(driver);
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  /** A pool whose checkouts and statements take the next outcome, then succeed. */
  const usePool = ({ checkout = [], statement = [] }: { checkout?: Error[]; statement?: Error[] }) => {
    const sent: string[] = [];
    const release = sinon.spy();
    const next = <T>(errors: Error[], value: T): Promise<T> => {
      const err = errors.shift();
      return err ? Promise.reject(err) : Promise.resolve(value);
    };
    const client = {
      query: (sql: string) => {
        sent.push(sql);
        return next(statement, { rows: [], rowCount: 1 });
      },
      release,
    };
    (driver as unknown as { Pool: unknown }).Pool = { connect: () => next(checkout, client) };
    return { sent, release };
  };

  for (const lost of [RESET, SHUTDOWN]) {
    it(`does not send a write again after ${lost.code}, and destroys its client`, async () => {
      for (const context of [QueryContext.Insert, QueryContext.InsertReturning, QueryContext.Upsert, QueryContext.Update, QueryContext.Delete, QueryContext.Schema]) {
        const { sent, release } = usePool({ statement: [lost] });

        await expect(driver.executeOnDb(UPDATE, [], context)).to.be.rejectedWith(WriteOutcomeUnknown).and.eventually.have.property('inner', lost);
        expect(sent, QueryContext[context]).to.deep.equal([UPDATE]);
        expect(release.args).to.deep.equal([[true]]);
      }
    });
  }

  it('does not send a raw write again that runs as a select', async () => {
    for (const write of [UPDATE, 'WITH moved AS (DELETE FROM jobs RETURNING *) SELECT * FROM moved', 'SELECT 1; DELETE FROM jobs', 'EXPLAIN (ANALYZE, FORMAT JSON) DELETE FROM jobs', 'EXPLAIN (FORMAT JSON) SELECT 1; DELETE FROM jobs']) {
      const { sent } = usePool({ statement: [RESET] });

      await expect(driver.executeOnDb(write, [], QueryContext.Select)).to.be.rejectedWith(WriteOutcomeUnknown);
      expect(sent).to.deep.equal([write]);
    }
  });

  it('sends a read again', async () => {
    for (const read of ['SELECT 1', '(SELECT 1) UNION (SELECT 2)', 'WITH t AS (SELECT 1) SELECT * FROM t']) {
      const { sent } = usePool({ statement: [RESET, SHUTDOWN] });

      await driver.executeOnDb(read, [], QueryContext.Select);
      expect(sent).to.deep.equal([read, read, read]);
    }
  });

  it('sends an explain again', async () => {
    const { sent } = usePool({ statement: [RESET] });

    // the fake pool answers without a plan
    await expect(driver.explain('SELECT 1', [])).to.be.rejectedWith(InvalidArgument);
    expect(sent).to.deep.equal(['EXPLAIN (FORMAT JSON) SELECT 1', 'EXPLAIN (FORMAT JSON) SELECT 1']);
  });

  it('retries a write that got no client, so was never sent', async () => {
    const { sent } = usePool({ checkout: [REFUSED, RESET] });

    await driver.executeOnDb(UPDATE, [], QueryContext.Update);
    expect(sent).to.deep.equal([UPDATE]);
  });
});
