import { DI } from '@spinajs/di';
import { OrmException, QueryContext, TransactionAborted } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import pg from 'pg';
import sinon from 'sinon';
import { PostgresOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

/** A pooled client that records its statements and fails the ones named in `failing`. */
function fakeClient(failing: Record<string, Error> = {}) {
  const statements: string[] = [];
  const failures = new Map(Object.entries(failing));
  const release = sinon.spy();
  const client = {
    query: (sql: string) => {
      statements.push(sql);
      const error = failures.get(sql);
      return error ? Promise.reject(error) : Promise.resolve({ rows: [], rowCount: 0 });
    },
    release,
  };
  return { client, statements, release };
}

describe('postgres transaction client (unit)', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'pg-tx-unit', Driver: 'orm-driver-postgres' }]);
  });

  afterEach(() => DI.clearCache());

  const usePool = (client: unknown) => {
    (driver as unknown as { Pool: unknown }).Pool = { connect: () => Promise.resolve(client) };
  };

  it('destroys the client when SET TRANSACTION fails after BEGIN', async () => {
    const standby = new Error('cannot use serializable mode in a hot standby');
    const fake = fakeClient({ 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE': standby });
    usePool(fake.client);

    await expect(driver.transaction(async () => 1, { isolation: 'SERIALIZABLE' })).to.be.rejectedWith(standby.message);
    expect(fake.statements).to.deep.equal(['BEGIN', 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE']);
    expect(fake.release.args).to.deep.equal([[true]]);
  });

  it('names the connection when the driver has no pool', async () => {
    await expect(driver.transaction(async () => 1)).to.be.rejectedWith('connection pg-tx-unit is not connected');
  });

  it('destroys the client when BEGIN itself fails', async () => {
    const fake = fakeClient({ BEGIN: new Error('connection reset') });
    usePool(fake.client);

    await expect(driver.transaction(async () => 1)).to.be.rejectedWith('connection reset');
    expect(fake.release.args).to.deep.equal([[true]]);
  });

  it('destroys the client when ROLLBACK fails, and still throws what the transaction threw', async () => {
    const fake = fakeClient({ ROLLBACK: new Error('rollback failed') });
    usePool(fake.client);

    await expect(
      driver.transaction(async () => {
        throw new Error('the work failed');
      }),
    ).to.be.rejectedWith('the work failed');
    expect(fake.statements).to.deep.equal(['BEGIN', 'ROLLBACK']);
    expect(fake.release.args).to.deep.equal([[true]]);
  });

  it('pools the client after a rollback that succeeded', async () => {
    const fake = fakeClient();
    usePool(fake.client);

    await expect(driver.transaction(async () => Promise.reject(new Error('the work failed')))).to.be.rejectedWith('the work failed');
    expect(fake.release.args).to.deep.equal([[false]]);
  });

  describe('a nested ROLLBACK TO SAVEPOINT that failed', () => {
    const lost = new Error('Query read timeout');

    const failNested = () =>
      driver.transaction(async () => {
        throw new Error('the inner work failed');
      });

    it('refuses the commit after a nested ROLLBACK TO SAVEPOINT failed, rolls back and destroys the client', async () => {
      const fake = fakeClient({ 'ROLLBACK TO SAVEPOINT "sp_1"': lost });
      usePool(fake.client);
      const committed = sinon.spy();

      const err = await driver
        .transaction(async () => {
          await driver.Transactions.afterCommit(committed);
          await failNested().catch(() => undefined);
          return 'the outer work';
        })
        .then(
          () => undefined,
          (e: unknown) => e,
        );

      expect(err).to.be.instanceOf(TransactionAborted).with.property('inner', lost);
      expect((err as OrmException).message).to.contain('ROLLBACK TO SAVEPOINT of a nested transaction failed').and.contain('nothing of it was written');
      expect(fake.statements).to.deep.equal(['BEGIN', 'SAVEPOINT "sp_1"', 'ROLLBACK TO SAVEPOINT "sp_1"', 'ROLLBACK']);
      expect(fake.release.args).to.deep.equal([[true]]);
      expect(committed.called).to.equal(false);
    });

    it('destroys the client once when the ROLLBACK after the refusal fails too', async () => {
      const fake = fakeClient({ 'ROLLBACK TO SAVEPOINT "sp_1"': lost, ROLLBACK: new Error('Query read timeout') });
      usePool(fake.client);

      const outer = driver.transaction(async () => {
        await failNested().catch(() => undefined);
      });

      await expect(outer).to.be.rejectedWith(OrmException, 'nothing of it was written');
      expect(fake.statements).to.deep.equal(['BEGIN', 'SAVEPOINT "sp_1"', 'ROLLBACK TO SAVEPOINT "sp_1"', 'ROLLBACK']);
      expect(fake.release.args).to.deep.equal([[true]]);
    });

    it('commits after a nested ROLLBACK TO SAVEPOINT that reached the server', async () => {
      const fake = fakeClient();
      usePool(fake.client);

      const result = await driver.transaction(async () => {
        await failNested().catch(() => undefined);
        return 'the outer work';
      });

      expect(result).to.equal('the outer work');
      expect(fake.statements).to.deep.equal(['BEGIN', 'SAVEPOINT "sp_1"', 'ROLLBACK TO SAVEPOINT "sp_1"', 'COMMIT']);
      expect(fake.release.args).to.deep.equal([[false]]);
    });

    it('refuses when the lost one is two levels down and the level above it released its savepoint', async () => {
      const fake = fakeClient({ 'ROLLBACK TO SAVEPOINT "sp_2"': lost });
      usePool(fake.client);

      const outer = driver.transaction(async () => {
        await driver.transaction(async () => {
          await failNested().catch(() => undefined);
        });
      });

      await expect(outer).to.be.rejectedWith(OrmException, 'nothing of it was written');
      expect(fake.statements).to.deep.equal(['BEGIN', 'SAVEPOINT "sp_1"', 'SAVEPOINT "sp_2"', 'ROLLBACK TO SAVEPOINT "sp_2"', 'RELEASE SAVEPOINT "sp_1"', 'ROLLBACK']);
      expect(fake.release.args).to.deep.equal([[true]]);
    });

    it('still refuses after a later nested transaction of the same transaction completed', async () => {
      const fake = fakeClient({ 'ROLLBACK TO SAVEPOINT "sp_1"': lost });
      usePool(fake.client);

      const outer = driver.transaction(async () => {
        await failNested().catch(() => undefined);
        await driver.transaction(async () => 'a healthy nested call');
      });

      await expect(outer).to.be.rejectedWith(OrmException, 'nothing of it was written');
      expect(fake.statements.slice(-3)).to.deep.equal(['SAVEPOINT "sp_2"', 'RELEASE SAVEPOINT "sp_2"', 'ROLLBACK']);
    });

    it('still refuses after a later nested transaction rolled back to its own savepoint', async () => {
      const fake = fakeClient({ 'ROLLBACK TO SAVEPOINT "sp_1"': lost });
      usePool(fake.client);

      const outer = driver.transaction(async () => {
        await failNested().catch(() => undefined);
        await failNested().catch(() => undefined);
      });

      await expect(outer).to.be.rejectedWith(OrmException, 'nothing of it was written');
      expect(fake.statements.slice(-3)).to.deep.equal(['SAVEPOINT "sp_2"', 'ROLLBACK TO SAVEPOINT "sp_2"', 'ROLLBACK']);
      expect(fake.release.args).to.deep.equal([[true]]);
    });

    it('does not carry into the next transaction on the same async path and the same client', async () => {
      const fake = fakeClient({ 'ROLLBACK TO SAVEPOINT "sp_1"': lost });
      usePool(fake.client);

      await expect(driver.transaction(() => failNested().catch(() => undefined))).to.be.rejectedWith(OrmException);
      fake.statements.length = 0;

      expect(await driver.transaction(async () => 'the next work')).to.equal('the next work');
      expect(fake.statements).to.deep.equal(['BEGIN', 'COMMIT']);
      expect(fake.release.args).to.deep.equal([[true], [false]]);
    });
  });

  it('refuses the commit after a statement got no answer from the server, rolls back and destroys the client', async () => {
    const timeout = new Error('Query read timeout');
    const fake = fakeClient({ 'SELECT pg_sleep(2)': timeout });
    usePool(fake.client);

    const err = await driver
      .transaction(async () => {
        await driver.executeOnDb('SELECT pg_sleep(2)', [], QueryContext.Select).catch(() => undefined);
        return 'the work';
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(err).to.be.instanceOf(TransactionAborted);
    expect(err).to.have.property('inner', timeout);
    expect(fake.statements).to.deep.equal(['BEGIN', 'SELECT pg_sleep(2)', 'ROLLBACK']);
    expect(fake.release.args).to.deep.equal([[true]]);
  });

  it('commits after a statement error the server answered, from pg or from PGlite, that the callback caught', async () => {
    const fake = fakeClient({
      'SELECT 1 FROM nope': Object.assign(new pg.DatabaseError('relation "nope" does not exist', 0, 'error'), { severity: 'ERROR', code: '42P01' }),
      // PGlite's DatabaseError is its own class, with the server's severity and SQLSTATE
      'SELECT 2 FROM nope': Object.assign(new Error('relation "nope" does not exist'), { severity: 'ERROR', code: '42P01' }),
    });
    usePool(fake.client);

    const result = await driver.transaction(async () => {
      await driver.executeOnDb('SELECT 1 FROM nope', [], QueryContext.Select).catch(() => undefined);
      await driver.executeOnDb('SELECT 2 FROM nope', [], QueryContext.Select).catch(() => undefined);
      return 'the work';
    });

    expect(result).to.equal('the work');
    expect(fake.statements).to.deep.equal(['BEGIN', 'SELECT 1 FROM nope', 'SELECT 2 FROM nope', 'COMMIT']);
    expect(fake.release.args).to.deep.equal([[false]]);
  });

  it('refuses the commit after a FATAL server answer that ended the session, and destroys the client', async () => {
    const fatal = Object.assign(new pg.DatabaseError('terminating connection due to administrator command', 0, 'error'), { severity: 'FATAL', code: '57P01' });
    const fake = fakeClient({ 'SELECT pg_sleep(5)': fatal });
    usePool(fake.client);

    const err = await driver
      .transaction(async () => {
        await driver.executeOnDb('SELECT pg_sleep(5)', [], QueryContext.Select).catch(() => undefined);
        return 'the work';
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(err).to.be.instanceOf(OrmException).with.property('inner', fatal);
    expect(fake.release.args).to.deep.equal([[true]]);
  });

  it('still refuses the commit after a statement got no answer, when a later nested call rolled back to its savepoint', async () => {
    const timeout = new Error('Query read timeout');
    const fake = fakeClient({ 'SELECT pg_sleep(2)': timeout });
    usePool(fake.client);

    const err = await driver
      .transaction(async () => {
        await driver.executeOnDb('SELECT pg_sleep(2)', [], QueryContext.Select).catch(() => undefined);
        await driver
          .transaction(async () => {
            throw new Error('the inner work failed');
          })
          .catch(() => undefined);
        return 'the work';
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(err).to.be.instanceOf(OrmException).with.property('inner', timeout);
    expect(fake.statements).to.deep.equal(['BEGIN', 'SELECT pg_sleep(2)', 'SAVEPOINT "sp_1"', 'ROLLBACK TO SAVEPOINT "sp_1"', 'ROLLBACK']);
    expect(fake.release.args).to.deep.equal([[true]]);
  });

  it('names the failed nested ROLLBACK TO SAVEPOINT when a statement also got no answer', async () => {
    const timeout = new Error('Query read timeout');
    const lost = new Error('Query read timeout');
    const fake = fakeClient({ 'SELECT pg_sleep(2)': timeout, 'ROLLBACK TO SAVEPOINT "sp_1"': lost });
    usePool(fake.client);

    const err = await driver
      .transaction(async () => {
        await driver.executeOnDb('SELECT pg_sleep(2)', [], QueryContext.Select).catch(() => undefined);
        await driver
          .transaction(async () => {
            throw new Error('the inner work failed');
          })
          .catch(() => undefined);
        return 'the work';
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(err).to.be.instanceOf(OrmException);
    expect((err as OrmException).message).to.contain('ROLLBACK TO SAVEPOINT of a nested transaction failed');
    expect(err).to.have.property('inner', lost);
    expect(fake.statements).to.deep.equal(['BEGIN', 'SELECT pg_sleep(2)', 'SAVEPOINT "sp_1"', 'ROLLBACK TO SAVEPOINT "sp_1"', 'ROLLBACK']);
    expect(fake.release.args).to.deep.equal([[true]]);
  });

  const unanswered = {
    // pg-protocol raises it itself for an unknown backend message byte: a desync, not an answer
    "pg-protocol's own 'received invalid response'": new pg.DatabaseError('received invalid response: 78', 0, 'error'),
    'a socket error with a code but no severity': Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' }),
    'an error whose severity is not a string': Object.assign(new Error('relation "nope" does not exist'), { severity: null, code: '42P01' }),
  };

  for (const [shape, error] of Object.entries(unanswered)) {
    it(`refuses the commit after ${shape}, and destroys the client`, async () => {
      const fake = fakeClient({ 'SELECT 1': error });
      usePool(fake.client);

      const err = await driver
        .transaction(async () => {
          await driver.executeOnDb('SELECT 1', [], QueryContext.Select).catch(() => undefined);
          return 'the work';
        })
        .then(
          () => undefined,
          (e: unknown) => e,
        );

      expect(err).to.be.instanceOf(OrmException).with.property('inner', error);
      expect(fake.statements).to.deep.equal(['BEGIN', 'SELECT 1', 'ROLLBACK']);
      expect(fake.release.args).to.deep.equal([[true]]);
    });
  }

  it('runs a statement issued after its transaction ended on a client of its own, not on the released one', async () => {
    const tx = fakeClient();
    const own = fakeClient();
    const clients = [tx.client, own.client];
    (driver as unknown as { Pool: unknown }).Pool = { connect: () => Promise.resolve(clients.shift()) };

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<unknown> = Promise.resolve();
    await driver.transaction(async () => {
      // a statement the callback forgot to await: it starts after the commit
      late = gate.then(() => driver.executeOnDb('SELECT 1', [], QueryContext.Select));
    });
    release();
    await late;

    expect(tx.statements).to.deep.equal(['BEGIN', 'COMMIT']);
    expect(own.statements).to.deep.equal(['SELECT 1']);
  });

  it('answers no current transaction once the transaction ended', async () => {
    usePool(fakeClient().client);
    let seen: unknown = 'not read';
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<void> = Promise.resolve();
    await driver.transaction(async () => {
      late = (async () => {
        await gate;
        seen = driver.Transactions.Current;
      })();
    });
    release();
    await late;

    expect(seen).to.equal(undefined);
  });

  /** Holds the client's COMMIT until `finish()`: work the transaction started can reach the driver while it is in flight. */
  const slowCommit = (fake: ReturnType<typeof fakeClient>) => {
    const query = fake.client.query;
    let sent: () => void = () => undefined;
    let finish: () => void = () => undefined;
    const commitSent = new Promise<void>((resolve) => (sent = resolve));
    const done = new Promise<void>((resolve) => (finish = resolve));
    fake.client.query = (sql: string) => {
      const answer = query(sql);
      if (sql !== 'COMMIT') return answer;
      sent();
      return done.then(() => answer);
    };
    return { commitSent, finish: () => finish() };
  };

  it('sends no savepoint statement to the released client when a nested transaction outlives its outermost one', async () => {
    for (const fails of [false, true]) {
      const tx = fakeClient();
      const own = fakeClient();
      const clients = [tx.client, own.client];
      (driver as unknown as { Pool: unknown }).Pool = { connect: () => Promise.resolve(clients.shift()) };
      const commit = slowCommit(tx);

      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let late: Promise<unknown> = Promise.resolve();
      const outer = driver.transaction(async () => {
        // started inside the transaction, it reaches the driver while the COMMIT is in flight
        late = commit.commitSent.then(() =>
          driver.transaction(async () => {
            await gate;
            await driver.executeOnDb('SELECT 1', [], QueryContext.Select);
            if (fails) throw new Error('late body failed');
          }),
        );
      });
      await commit.commitSent;
      await new Promise((resolve) => setImmediate(resolve));
      commit.finish();
      await outer;
      release();
      const outcome = await late.then(
        () => 'resolved',
        (err: Error) => err.message,
      );

      expect(outcome).to.equal(fails ? 'late body failed' : 'resolved');
      expect(tx.statements).to.deep.equal(['BEGIN', 'COMMIT']);
      expect(own.statements).to.deep.equal(['BEGIN', 'SELECT 1', fails ? 'ROLLBACK' : 'COMMIT']);
    }
  });

  it('runs a nested transaction whose turn comes after its outermost one ended as a transaction of its own', async () => {
    const tx = fakeClient();
    const first = fakeClient();
    const second = fakeClient();
    const clients = [tx.client, first.client, second.client];
    (driver as unknown as { Pool: unknown }).Pool = { connect: () => Promise.resolve(clients.shift()) };
    const commit = slowCommit(tx);

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<unknown> = Promise.resolve();
    const outer = driver.transaction(async () => {
      // two nested transactions started while the COMMIT is in flight: each runs as a transaction of its own
      late = commit.commitSent.then(() => Promise.all([driver.transaction(() => gate), driver.transaction(() => driver.executeOnDb('SELECT 2', [], QueryContext.Select))]));
    });
    await commit.commitSent;
    await new Promise((resolve) => setImmediate(resolve));
    commit.finish();
    await outer;
    release();
    await late;

    expect(tx.statements).to.deep.equal(['BEGIN', 'COMMIT']);
    expect([first.statements, second.statements]).to.have.deep.members([
      ['BEGIN', 'COMMIT'],
      ['BEGIN', 'SELECT 2', 'COMMIT'],
    ]);
  });

  it("sends nothing to the client after the COMMIT for a nested call started on its parent savepoint's RELEASE path", async () => {
    for (const fails of [false, true]) {
      const tx = fakeClient();
      const own = fakeClient();
      const clients = [tx.client, own.client];
      (driver as unknown as { Pool: unknown }).Pool = { connect: () => Promise.resolve(clients.shift()) };
      const commit = slowCommit(tx);

      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let start: () => Promise<unknown> = () => Promise.resolve();
      let late: Promise<unknown> = Promise.resolve();
      const query = tx.client.query;
      tx.client.query = (sql: string) => {
        const answer = query(sql);
        // started on the end statement's own path (driver code), not from the savepoint callback: no drain waits for it
        if (sql === 'RELEASE SAVEPOINT "sp_1"') late = start();
        return answer;
      };
      const outer = driver.transaction(async () => {
        await driver.transaction(async () => {
          start = () =>
            driver.transaction(async () => {
              await gate;
              await driver.executeOnDb('SELECT 1', [], QueryContext.Select);
              if (fails) throw new Error('late body failed');
            });
        });
      });
      await commit.commitSent;
      release();
      await new Promise((resolve) => setImmediate(resolve));
      commit.finish();
      await outer;
      const outcome = await late.then(
        () => 'resolved',
        (err: Error) => err.message,
      );

      expect(outcome).to.equal(fails ? 'late body failed' : 'resolved');
      expect(tx.statements).to.deep.equal(['BEGIN', 'SAVEPOINT "sp_1"', 'RELEASE SAVEPOINT "sp_1"', 'SAVEPOINT "sp_2"', 'COMMIT']);
      expect(own.statements).to.deep.equal(['SELECT 1']);
    }
  });

  /** Holds the client's ROLLBACK until `finish()`. */
  const slowRollback = (fake: ReturnType<typeof fakeClient>) => {
    const query = fake.client.query;
    let sent: () => void = () => undefined;
    let finish: () => void = () => undefined;
    const rollbackSent = new Promise<void>((resolve) => (sent = resolve));
    const done = new Promise<void>((resolve) => (finish = resolve));
    fake.client.query = (sql: string) => {
      const answer = query(sql);
      if (sql !== 'ROLLBACK') return answer;
      sent();
      return done.then(() => answer);
    };
    return { rollbackSent, finish: () => finish() };
  };

  it('runs a write that arrives while its ROLLBACK is in flight after the end, so its afterCommit callback runs', async () => {
    const tx = fakeClient();
    const own = fakeClient();
    const clients = [tx.client, own.client];
    (driver as unknown as { Pool: unknown }).Pool = { connect: () => Promise.resolve(clients.shift()) };
    const rollback = slowRollback(tx);
    const ran: string[] = [];

    let late: Promise<void> = Promise.resolve();
    const outer = driver.transaction(async () => {
      // started inside the transaction without an await: its UPDATE reaches the driver while the ROLLBACK is in flight
      late = (async () => {
        await rollback.rollbackSent;
        await driver.executeOnDb('UPDATE t SET revoked = true', [], QueryContext.Update);
        await driver.Transactions.afterCommit(() => {
          ran.push('published');
        });
      })();
      throw new Error('body failed');
    });
    await rollback.rollbackSent;
    await new Promise((resolve) => setImmediate(resolve));
    const before = [...own.statements];
    rollback.finish();
    await expect(outer).to.be.rejectedWith('body failed');
    await late;

    expect(before).to.deep.equal([], 'nothing runs before the ROLLBACK answered');
    expect(tx.statements).to.deep.equal(['BEGIN', 'ROLLBACK']);
    expect(own.statements).to.deep.equal(['UPDATE t SET revoked = true']);
    expect(ran).to.deep.equal(['published']);
  });

  it('runs a nested transaction that arrives while its ROLLBACK is in flight after the end, so an afterCommit callback after it runs', async () => {
    const tx = fakeClient();
    const own = fakeClient();
    const clients = [tx.client, own.client];
    (driver as unknown as { Pool: unknown }).Pool = { connect: () => Promise.resolve(clients.shift()) };
    const rollback = slowRollback(tx);
    const ran: string[] = [];

    let late: Promise<void> = Promise.resolve();
    const outer = driver.transaction(async () => {
      late = (async () => {
        await rollback.rollbackSent;
        await driver.transaction(() => driver.executeOnDb('UPDATE t SET revoked = true', [], QueryContext.Update));
        await driver.Transactions.afterCommit(() => {
          ran.push('published');
        });
      })();
      throw new Error('body failed');
    });
    await rollback.rollbackSent;
    await new Promise((resolve) => setImmediate(resolve));
    const before = [...own.statements];
    rollback.finish();
    await expect(outer).to.be.rejectedWith('body failed');
    await late;

    expect(before).to.deep.equal([], 'nothing runs before the ROLLBACK answered');
    expect(own.statements).to.deep.equal(['BEGIN', 'UPDATE t SET revoked = true', 'COMMIT']);
    expect(ran).to.deep.equal(['published']);
  });

  it('runs an afterCommit callback registered after its transaction ended at once', async () => {
    usePool(fakeClient().client);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const ran: string[] = [];
    let late: Promise<void> = Promise.resolve();
    await driver.transaction(async () => {
      // a callback registered after an await the transaction callback did not wait for
      late = (async () => {
        await gate;
        await driver.Transactions.afterCommit(() => {
          ran.push('late');
        });
      })();
    });
    release();
    await late;

    expect(ran).to.deep.equal(['late']);
  });

  it('starts a statement that reaches its turn after its transaction ended in the same step', () => {
    const turns = driver.Transactions as unknown as { _afterTurn(ctx: object, level: object, run: () => Promise<void>): Promise<void> };
    let started = false;
    void turns._afterTurn({ ended: true, end: Promise.resolve() }, {}, () => {
      started = true;
      return Promise.resolve();
    });

    expect(started).to.equal(true);
  });
});
