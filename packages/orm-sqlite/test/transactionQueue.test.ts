import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm, QueryContext } from '@spinajs/orm';
import type { ITransactionContext } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function names(): Promise<string[]> {
  return (await driver().select().from('gap_tx').orderBy('Id').asRaw<{ Name: string }[]>()).map((r) => r.Name);
}

/** Opens a transaction that inserts `inside`, then waits for `finish()` and rolls back. */
function rolledBackTransaction() {
  let opened!: () => void;
  const isOpen = new Promise<void>((resolve) => (opened = resolve));
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));

  const outcome = driver()
    .transaction(async () => {
      await driver().insert().into('gap_tx').values({ Name: 'inside' });
      opened();
      await finished;
      throw new Error('roll back');
    })
    .then(
      () => 'committed',
      (err: Error) => err.message,
    );

  return { isOpen, finish, outcome };
}

describe('sqlite transaction serialisation', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('gap_tx', (table) => {
        table.int('Id').primaryKey().autoIncrement();
        table.string('Name');
      });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('reports no concurrent transactions', () => {
    expect(driver().supportedFeatures().concurrentTransactions).to.eq(false);
  });

  it('runs two concurrent outermost transactions one after the other, both committed', async () => {
    const order: string[] = [];

    await Promise.all([
      driver().transaction(async () => {
        order.push('a:start');
        await driver().insert().into('gap_tx').values({ Name: 'a' });
        await sleep(20);
        order.push('a:end');
      }),
      driver().transaction(async () => {
        order.push('b:start');
        await driver().insert().into('gap_tx').values({ Name: 'b' });
        order.push('b:end');
      }),
    ]);

    expect(order).to.deep.eq(['a:start', 'a:end', 'b:start', 'b:end']);
    expect(await names()).to.deep.eq(['a', 'b']);
  });

  it('holds a write from another async path until the open transaction ends, so it is not rolled back with it', async () => {
    const tx = rolledBackTransaction();
    await tx.isOpen;

    let outsideDone = false;
    const outside = (async () => {
      await driver().insert().into('gap_tx').values({ Name: 'outside' }).execute();
      outsideDone = true;
    })();

    await sleep(30);
    expect(outsideDone, 'the outside write ran inside the open transaction').to.eq(false);

    tx.finish();
    expect(await tx.outcome).to.eq('roll back');
    await outside;
    expect(await names()).to.deep.eq(['outside']);
  });

  it('holds a read from another async path, so it never sees uncommitted rows', async () => {
    const tx = rolledBackTransaction();
    await tx.isOpen;

    const read = names();
    await sleep(30);

    tx.finish();
    await tx.outcome;
    expect(await read).to.deep.eq([]);
  });

  it('lets a write submitted just before BEGIN finish outside the transaction', async () => {
    const lost: number[] = [];

    for (let i = 0; i < 500; i++) {
      const outside = driver().insert().into('gap_tx').values({ Name: `outside-${i}` }).execute();
      const tx = driver()
        .transaction(async () => {
          throw new Error('roll back');
        })
        .catch(() => undefined);
      await Promise.all([outside, tx]);

      if ((await driver().select().from('gap_tx').where('Name', `outside-${i}`).asRaw<unknown[]>()).length === 0) {
        lost.push(i);
      }
    }

    expect(lost).to.deep.eq([]);
  });

  it('lets an afterCommit callback open a transaction of its own', async () => {
    await driver().transaction(async (tx) => {
      await tx.insert().into('gap_tx').values({ Name: 'main' });
      await tx.Transactions.afterCommit(async () => {
        await driver().transaction(async () => {
          await driver().insert().into('gap_tx').values({ Name: 'after' });
        });
      });
    });

    expect(await names()).to.deep.eq(['main', 'after']);
  });

  it('runs statements sent together in one transaction in the order they were sent', async () => {
    const sent = Array.from({ length: 50 }, (_, i) => `w${i}`);

    await driver().transaction(() => Promise.all(sent.map((Name) => driver().insert().into('gap_tx').values({ Name }).execute())));

    expect(await names()).to.deep.eq(sent);
  });

  it('keeps statements issued after a timer or inside Promise.all in the transaction', async () => {
    const outcome = await driver()
      .transaction(async () => {
        await sleep(5);
        await Promise.all([driver().insert().into('gap_tx').values({ Name: 'a' }), driver().insert().into('gap_tx').values({ Name: 'b' })]);
        await new Promise<void>((resolve) => setImmediate(resolve));
        await driver().insert().into('gap_tx').values({ Name: 'c' });
        throw new Error('roll back');
      })
      .then(
        () => 'committed',
        (err: Error) => err.message,
      );

    expect(outcome).to.eq('roll back');
    expect(await names()).to.deep.eq([]);
  });

  it('lets an afterCommit callback write outside a transaction', async () => {
    await driver().transaction(async (tx) => {
      await tx.insert().into('gap_tx').values({ Name: 'main' });
      await tx.Transactions.afterCommit(async () => {
        await driver().insert().into('gap_tx').values({ Name: 'after' });
      });
    });

    expect(await names()).to.deep.eq(['main', 'after']);
  });

  it('releases the gate and the queue when BEGIN fails', async () => {
    const d = driver() as unknown as { beginStatement: () => string };
    const original = d.beginStatement;
    d.beginStatement = function (this: unknown) {
      d.beginStatement = original;
      return 'BEGIN NONSENSE';
    };

    const failed = driver()
      .transaction(async () => 'never')
      .then(
        () => 'committed',
        (err: Error) => err.message,
      );

    expect(await failed).to.match(/syntax error/);
    await driver().insert().into('gap_tx').values({ Name: 'outside' });
    await driver().transaction(async () => {
      await driver().insert().into('gap_tx').values({ Name: 'next' });
    });
    expect(await names()).to.deep.eq(['outside', 'next']);
  });

  it('releases the gate and the queue when COMMIT fails', async () => {
    await driver().executeOnDb('PRAGMA foreign_keys = ON', [], QueryContext.Schema);
    await driver().executeOnDb('CREATE TABLE gap_parent (Id INTEGER PRIMARY KEY)', [], QueryContext.Schema);
    await driver().executeOnDb('CREATE TABLE gap_child (Id INTEGER PRIMARY KEY, ParentId INTEGER REFERENCES gap_parent (Id) DEFERRABLE INITIALLY DEFERRED)', [], QueryContext.Schema);

    const failed = driver()
      .transaction(async () => {
        await driver().insert().into('gap_child').values({ ParentId: 404 });
      })
      .then(
        () => 'committed',
        (err: Error) => err.message,
      );

    expect(await failed).to.match(/FOREIGN KEY constraint failed/);
    await driver().insert().into('gap_tx').values({ Name: 'outside' });
    await driver().transaction(async () => {
      await driver().insert().into('gap_tx').values({ Name: 'next' });
    });
    expect(await names()).to.deep.eq(['outside', 'next']);
    expect(await driver().select().from('gap_child').asRaw()).to.deep.eq([]);
  });

  it('runs a nested transaction as a savepoint without waiting', async () => {
    expect(await driver().transaction(async () => driver().transaction(async () => 'inner'))).to.eq('inner');
  });

  it('holds a write issued after its own transaction ended until the open transaction ends, so it is not rolled back with it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<unknown> = Promise.resolve();
    await driver().transaction(async () => {
      // a write the callback forgot to await: it starts after the commit
      late = gate.then(() => driver().insert().into('gap_tx').values({ Name: 'late' }).execute());
    });

    const tx = rolledBackTransaction();
    await tx.isOpen;
    release();
    await sleep(30);
    tx.finish();
    expect(await tx.outcome).to.eq('roll back');
    await late;
    expect(await names()).to.deep.eq(['late']);
  });

  it("holds a read issued after its own transaction ended, so it never sees the open transaction's uncommitted rows", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<string[]> = Promise.resolve([]);
    await driver().transaction(async () => {
      late = gate.then(() => names());
    });

    const tx = rolledBackTransaction();
    await tx.isOpen;
    release();
    await sleep(30);
    tx.finish();
    await tx.outcome;
    expect(await late).to.deep.eq([]);
  });

  it('retries SQLITE_BUSY under a statement issued after its own transaction ended, as outside any transaction', async () => {
    const busy = Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let retryable: Promise<boolean> = Promise.resolve(false);
    await driver().transaction(async () => {
      retryable = gate.then(() => driver().isRetryableError(busy));
    });
    release();

    expect(await retryable).to.eq(true);
  });
});

/** Holds COMMIT's result after it ran on the handle, as a slow fsync or a SQLITE_BUSY retry does. */
class HeldCommitSqlite extends SqliteOrmDriver {
  // one row per INSERT, so a two-row insert is a split insert
  public override readonly MaxInsertRows = 1;

  public commitRan: () => void = () => undefined;
  public readonly ran = new Promise<void>((resolve) => (this.commitRan = resolve));
  public finish: () => void = () => undefined;
  private readonly held = new Promise<void>((resolve) => (this.finish = resolve));

  protected override async _commit(ctx: ITransactionContext): Promise<void> {
    await super._commit(ctx);
    this.commitRan();
    await this.held;
  }
}

describe('sqlite transaction serialisation with a COMMIT in flight', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(HeldCommitSqlite).as('orm-driver-sqlite');
  });

  // a suite left with this driver hangs at its first COMMIT
  after(() => DI.unregister('orm-driver-sqlite', HeldCommitSqlite));

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('gap_tx', (table) => {
        table.int('Id').primaryKey().autoIncrement();
        table.string('Name');
      });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('leaves the writer outside any transaction after a nested call made while the COMMIT was in flight', async () => {
    const d = driver() as HeldCommitSqlite;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<unknown> = Promise.resolve();
    const outer = d.transaction(async () => {
      // a nested call the callback did not await reaches the driver while the COMMIT is in flight
      late = d.ran.then(() =>
        d.transaction(async () => {
          await gate;
          await d.insert().into('gap_tx').values({ Name: 'late' });
        }),
      );
    });
    await d.ran;
    await sleep(20);
    d.finish();
    await outer;
    release();
    await late.catch(() => undefined);

    await d.transaction(async () => {
      await d.insert().into('gap_tx').values({ Name: 'next' });
    });
    expect(await names()).to.include.members(['late', 'next']);
  });

  /** Runs `work` from the transaction's async context once its COMMIT ran, and settles it after the transaction ended. */
  async function inEndWindow(work: () => PromiseLike<unknown>): Promise<string> {
    const d = driver() as HeldCommitSqlite;
    let late: Promise<unknown> = Promise.resolve();
    const outer = d.transaction(async () => {
      late = d.ran.then(work);
    });
    await d.ran;
    await sleep(20);
    d.finish();
    await outer;
    return late.then(
      () => 'done',
      (err: Error) => err.message,
    );
  }

  it('does not let a transactional middleware join a transaction whose COMMIT is in flight', async () => {
    const d = driver() as HeldCommitSqlite;
    const outcome = await inEndWindow(() =>
      d
        .insert()
        .into('gap_tx')
        .values({ Name: 'late' })
        .attachMiddleware({
          transactional: () => true,
          afterQueryExecution: () => {
            throw new Error('after hook failed');
          },
        }),
    );

    expect(outcome).to.eq('after hook failed');
    expect(await names()).to.deep.eq([]);
  });

  it('runs a split insert issued while the COMMIT is in flight in one transaction of its own', async () => {
    const d = driver() as HeldCommitSqlite;
    const outcome = await inEndWindow(() =>
      d
        .insert()
        .into('gap_tx')
        .values([
          { Id: 100, Name: 'first chunk' },
          { Id: 100, Name: 'second chunk' },
        ]),
    );

    expect(outcome).to.match(/UNIQUE constraint failed/);
    expect(await names()).to.deep.eq([]);
  });
});
