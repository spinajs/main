/* eslint-disable @typescript-eslint/no-floating-promises */
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { unlinkSync, existsSync } from 'fs';
import { join } from 'path';
import '@spinajs/log';
import { SqliteOrmDriver } from './../src/index.js';
import { ConnectionConf } from './common.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const DB_FILE = join(process.cwd(), 'test', 'read-pool.sqlite');

function removeDbFiles() {
  // A journal leaves -wal / -shm siblings behind; removing only the main file leaves stale state.
  [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`].forEach((f) => {
    if (existsSync(f)) {
      unlinkSync(f);
    }
  });
}

interface ReadPoolInternals {
  ReadPool: unknown[];
  Db: unknown;
  handleFor(context: QueryContext): unknown;
}

function internals(d: SqliteOrmDriver): ReadPoolInternals {
  const view: ReadPoolInternals = d as any;
  return view;
}

/**
 * Builds the driver directly rather than going through `Orm`.
 *
 * Resolving `Orm` runs `reloadTableInfo()`, which writes column descriptors into module-level
 * model metadata that `DI.clearCache()` does not reset — so a suite that resolves `Orm` against
 * its own database perturbs every later suite in this package. The read pool is a driver
 * concern, so there is nothing to gain from the round trip.
 */
async function makeDriver(options: Record<string, unknown>): Promise<SqliteOrmDriver> {
  const d = await DI.resolve<SqliteOrmDriver>('orm-driver-sqlite', [{ Driver: 'orm-driver-sqlite', Name: 'readpool', ...options }]);
  await d.connect();
  return d;
}

describe('Sqlite - read handle pool', function () {
  this.timeout(20000);

  let driver: SqliteOrmDriver;

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    removeDbFiles();
    driver = await makeDriver({ Filename: DB_FILE, Pool: { Max: 3 } });
  });

  afterEach(async () => {
    await driver.disconnect();
    removeDbFiles();
  });

  it('opens Pool.Max - 1 read handles alongside the writer', () => {
    expect(internals(driver).ReadPool).to.have.length(2);
  });

  it('reports the writer plus every read handle in poolMetrics', () => {
    expect(driver.poolMetrics()).to.deep.equal({ Size: 3, InUse: 0, Waiting: 0 });
  });

  it('runs concurrent selects without serializing on the writer handle', async () => {
    await driver.executeOnDb('CREATE TABLE rp (Id INTEGER PRIMARY KEY, V TEXT)', [], QueryContext.Schema);
    await driver.executeOnDb('INSERT INTO rp (V) VALUES (?)', ['a'], QueryContext.Insert);

    const results = await Promise.all([
      driver.executeOnDb('SELECT * FROM rp', [], QueryContext.Select),
      driver.executeOnDb('SELECT * FROM rp', [], QueryContext.Select),
      driver.executeOnDb('SELECT * FROM rp', [], QueryContext.Select),
    ]);

    results.forEach((r) => expect(r).to.have.length(1));
  });

  it('sends everything that is not a plain select to the writer handle', () => {
    const writer = internals(driver).Db;

    [QueryContext.Insert, QueryContext.Update, QueryContext.Delete, QueryContext.Schema, QueryContext.Transaction, QueryContext.Upsert, QueryContext.InsertReturning].forEach((ctx) => {
      expect(internals(driver).handleFor(ctx)).to.equal(writer);
    });
  });

  it('keeps a transaction on the writer handle even for selects', async () => {
    await driver.executeOnDb('CREATE TABLE rp3 (Id INTEGER PRIMARY KEY)', [], QueryContext.Schema);

    await driver.transaction(async () => {
      expect(internals(driver).handleFor(QueryContext.Select)).to.equal(internals(driver).Db);
    });
  });

  it('sends a select issued after its own transaction ended to a read handle', async () => {
    let handle: unknown;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<void> = Promise.resolve();
    await driver.transaction(async () => {
      // a read the callback forgot to await: it starts after the commit
      late = (async () => {
        await gate;
        handle = internals(driver).handleFor(QueryContext.Select);
      })();
    });
    release();
    await late;

    expect(internals(driver).ReadPool).to.include(handle);
  });

  it('round-robins selects across the read handles and never the writer', () => {
    const chosen = [1, 2, 3, 4].map(() => internals(driver).handleFor(QueryContext.Select));

    expect(new Set(chosen).size).to.equal(2);
    expect(chosen[0]).to.equal(chosen[2]);
    expect(chosen[1]).to.equal(chosen[3]);
    expect(chosen).to.not.include(internals(driver).Db);
  });

  it('a read handle sees committed writes made on the writer', async () => {
    await driver.executeOnDb('CREATE TABLE rp4 (Id INTEGER PRIMARY KEY, V TEXT)', [], QueryContext.Schema);
    await driver.executeOnDb('INSERT INTO rp4 (V) VALUES (?)', ['written-on-writer'], QueryContext.Insert);

    const rows = (await driver.executeOnDb('SELECT V FROM rp4', [], QueryContext.Select)) as Array<{ V: string }>;

    expect(rows.map((r) => r.V)).to.deep.equal(['written-on-writer']);
  });

  it('reads the catalog as the last schema change left it, on every read handle', async () => {
    const ddl = (sql: string) => driver.executeOnDb(sql, [], QueryContext.Schema);
    const catalog = async () => ({
      columns: (await driver.schema().tableInfo('rp_child')).map((c) => [c.Name, c.AutoIncrement, c.Unique, c.IsForeignKey]),
      indexes: (await driver.schema().tableIndexes('rp_child')).map((i) => i.columns),
      foreignKeys: (await driver.schema().tableForeignKeys('rp_child')).map((k) => k.column),
    });
    await ddl('CREATE TABLE rp_parent (Id INTEGER PRIMARY KEY)');
    // each handle has parsed the schema before the table exists
    await Promise.all(internals(driver).ReadPool.map(() => driver.schema().tableIndexes('rp_parent')));

    await ddl('CREATE TABLE rp_child (Id TEXT PRIMARY KEY, Code TEXT UNIQUE, ParentId INTEGER REFERENCES rp_parent (Id))');
    const expected = {
      columns: [
        ['Id', false, true, false],
        ['Code', false, true, false],
        ['ParentId', false, false, true],
      ],
      indexes: [['Id'], ['Code']],
      foreignKeys: ['ParentId'],
    };

    expect(await catalog()).to.deep.equal(expected);
    expect(await catalog()).to.deep.equal(expected);
  });

  it('Pool.Max of 1 opens no read handles', async () => {
    const d = await makeDriver({ Filename: DB_FILE, Pool: { Max: 1 } });

    expect(internals(d).ReadPool).to.have.length(0);
    expect(internals(d).handleFor(QueryContext.Select)).to.equal(internals(d).Db);

    await d.disconnect();
  });

  it('an in-memory database never opens read handles', async () => {
    // :memory: gives every handle its OWN private database, so a read pool would query empty
    // databases. The driver must refuse to build one.
    const d = await makeDriver({ Filename: ':memory:', Pool: { Max: 4 } });

    expect(internals(d).ReadPool).to.have.length(0);
    expect(internals(d).handleFor(QueryContext.Select)).to.equal(internals(d).Db);

    await d.disconnect();
  });

  it('disconnect closes every read handle', async () => {
    const d = await makeDriver({ Filename: DB_FILE, Pool: { Max: 3 } });
    expect(internals(d).ReadPool).to.have.length(2);

    await d.disconnect();

    expect(internals(d).ReadPool).to.have.length(0);
    expect(d.poolMetrics()).to.deep.equal({ Size: 0, InUse: 0, Waiting: 0 });
  });
});

class WriterReadsDriver extends SqliteOrmDriver {
  protected usesWriter(): boolean {
    return true;
  }
}

describe('Sqlite - read routing overridden by a subclass', function () {
  this.timeout(20000);

  let driver: SqliteOrmDriver;

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(WriterReadsDriver).as('orm-driver-sqlite-writer-reads');
  });

  beforeEach(async () => {
    removeDbFiles();
    driver = await DI.resolve<SqliteOrmDriver>('orm-driver-sqlite-writer-reads', [{ Driver: 'orm-driver-sqlite-writer-reads', Name: 'writer-reads', Filename: DB_FILE, Pool: { Max: 3 } }]);
    await driver.connect();
  });

  afterEach(async () => {
    await driver.disconnect();
    removeDbFiles();
  });

  it('holds an outside select it routes to the writer until the open transaction ends', async () => {
    await driver.executeOnDb('CREATE TABLE rp5 (Id INTEGER PRIMARY KEY, V TEXT)', [], QueryContext.Schema);
    expect(internals(driver).ReadPool).to.have.length(2);

    let opened!: () => void;
    const isOpen = new Promise<void>((resolve) => (opened = resolve));
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));

    const tx = driver
      .transaction(async () => {
        await driver.executeOnDb('INSERT INTO rp5 (V) VALUES (?)', ['inside'], QueryContext.Insert);
        opened();
        await finished;
        throw new Error('roll back');
      })
      .catch(() => undefined);
    await isOpen;

    let readDone = false;
    const read = driver.executeOnDb('SELECT V FROM rp5', [], QueryContext.Select).then((rows) => {
      readDone = true;
      return rows;
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(readDone, 'the select ran on the writer inside the open transaction').to.eq(false);

    finish();
    await tx;
    expect(await read).to.deep.eq([]);
  });
});
