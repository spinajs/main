import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { OrmException, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { existsSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sinon from 'sinon';
import '@spinajs/log';
import { SqliteOrmDriver } from './../src/index.js';
import { ConnectionConf } from './common.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const DB_FILE = join(tmpdir(), `spinajs-table-keys-${process.pid}.sqlite`);

function removeDbFiles() {
  [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`, `${DB_FILE}-journal`].forEach((f) => {
    if (existsSync(f)) {
      unlinkSync(f);
    }
  });
}

describe('Sqlite - dropUnique() and Transactions.schemaChange()', function () {
  this.timeout(20000);

  const opened: SqliteOrmDriver[] = [];

  async function driver(options: Record<string, unknown> = { ForeignKeys: true }): Promise<SqliteOrmDriver> {
    const d = await DI.resolve<SqliteOrmDriver>('orm-driver-sqlite', [{ Driver: 'orm-driver-sqlite', Name: 'keys', Filename: DB_FILE, ...options }]);
    await d.connect();
    opened.push(d);
    return d;
  }

  const sql = (d: SqliteOrmDriver, statement: string) => d.executeOnDb(statement, [], QueryContext.Schema);
  const read = (d: SqliteOrmDriver, statement: string) => d.executeOnDb(statement, [], QueryContext.Select) as Promise<Array<Record<string, unknown>>>;
  const indexNames = async (d: SqliteOrmDriver, table: string) => (await read(d, `PRAGMA index_list(${table})`)).map((r) => r.name).sort();
  const rows = (d: SqliteOrmDriver, table: string) => read(d, `SELECT * FROM ${table} ORDER BY 1`);

  async function teamsWithGroups(d: SqliteOrmDriver) {
    await sql(d, 'CREATE TABLE teams (id INTEGER PRIMARY KEY, slug TEXT UNIQUE, name TEXT)');
    await sql(d, 'CREATE TABLE groups (id INTEGER PRIMARY KEY, team_id INTEGER NOT NULL REFERENCES teams (id) ON DELETE CASCADE)');
    await sql(d, "INSERT INTO teams (id, slug, name) VALUES (1, 'a', 'A'), (2, 'b', 'B')");
    await sql(d, 'INSERT INTO groups (id, team_id) VALUES (10, 1), (20, 2)');
  }

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(() => {
    removeDbFiles();
  });

  afterEach(async () => {
    sinon.restore();
    await Promise.all(opened.splice(0).map((d) => d.disconnect()));
    removeDbFiles();
  });

  it("drops a column's UNIQUE by a rebuild that keeps the rows, columns, indexes and triggers", async () => {
    const d = await driver();
    await sql(d, 'CREATE TABLE teams (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT)');
    await sql(d, 'CREATE INDEX teams_name ON teams (name)');
    await sql(d, 'CREATE TABLE audit (team INTEGER)');
    await sql(d, 'CREATE TRIGGER teams_audit AFTER UPDATE ON teams BEGIN INSERT INTO audit (team) VALUES (new.id); END');
    await sql(d, "INSERT INTO teams (id, slug, name) VALUES (1, 'a', 'A'), (2, 'b', 'B')");
    const columns = await read(d, 'PRAGMA table_info(teams)');

    await d.schema().alterTable('teams', (table) => table.dropUnique(['slug']));

    expect(await rows(d, 'teams')).to.deep.equal([
      { id: 1, slug: 'a', name: 'A' },
      { id: 2, slug: 'b', name: 'B' },
    ]);
    expect(await read(d, 'PRAGMA table_info(teams)')).to.deep.equal(columns);
    expect(await indexNames(d, 'teams')).to.deep.equal(['teams_name']);
    expect(await read(d, "SELECT name FROM sqlite_master WHERE type = 'trigger'")).to.deep.equal([{ name: 'teams_audit' }]);
    await sql(d, "INSERT INTO teams (id, slug) VALUES (3, 'same'), (4, 'same')");
  });

  it('drops a unique index with DROP INDEX, without a rebuild', async () => {
    const d = await driver();
    await sql(d, 'CREATE TABLE teams (id INTEGER PRIMARY KEY, slug TEXT)');
    await sql(d, 'CREATE UNIQUE INDEX teams_slug ON teams (slug)');
    const rebuild = sinon.spy(d, 'rebuildTable');

    await d.schema().alterTable('teams', (table) => table.dropUnique(['slug']));

    expect(rebuild.called).to.eq(false);
    expect(await indexNames(d, 'teams')).to.deep.equal([]);
  });

  it('refuses, naming the view, when a view names the table, and leaves the table as it was', async () => {
    const d = await driver();
    await sql(d, 'CREATE TABLE teams (id INTEGER PRIMARY KEY, slug TEXT UNIQUE)');
    await sql(d, "INSERT INTO teams (id, slug) VALUES (1, 'a')");
    await sql(d, 'CREATE VIEW teams_v AS SELECT slug FROM teams');

    const refusal = await d.schema().alterTable('teams', (table) => table.dropUnique(['slug'])).then(
      () => undefined,
      (err: unknown) => err,
    );

    expect(refusal).to.be.instanceOf(NotSupported);
    expect((refusal as NotSupported).message).to.eq('sqlite rebuilds teams by renaming a new table, which fails on view teams_v that name it: drop them first and create them again after');
    expect((refusal as NotSupported).inner).to.be.instanceOf(Error);
    expect(await rows(d, 'teams')).to.deep.equal([{ id: 1, slug: 'a' }]);
    expect(await indexNames(d, 'teams')).to.deep.equal(['sqlite_autoindex_teams_1']);
  });

  it('rebuilds beside a view that holds the table name only in a string literal', async () => {
    const d = await driver();
    await sql(d, 'CREATE TABLE teams (id INTEGER PRIMARY KEY, slug TEXT UNIQUE, name VARCHAR(10))');
    await sql(d, 'CREATE TABLE other (id INTEGER)');
    await sql(d, "CREATE VIEW labels AS SELECT 'teams' AS label FROM other");

    await d.schema().alterTable('teams', (table) => table.dropUnique(['slug']));
    await d.schema().alterTable('teams', (t) => t.string('name', 20).modify());

    expect(await indexNames(d, 'teams')).to.deep.equal([]);
  });

  it('leaves a partial unique index, and refuses when it is the only one', async () => {
    const d = await driver();
    await sql(d, 'CREATE TABLE teams (id INTEGER PRIMARY KEY, slug TEXT UNIQUE, deleted_at TEXT)');
    await sql(d, 'CREATE UNIQUE INDEX teams_live ON teams (slug) WHERE deleted_at IS NULL');

    await d.schema().alterTable('teams', (table) => table.dropUnique(['slug']));
    expect(await indexNames(d, 'teams')).to.deep.equal(['teams_live']);

    await expect(d.schema().alterTable('teams', (table) => table.dropUnique(['slug']))).to.be.rejectedWith(OrmException, 'table teams has no unique key over (slug)');
    expect(await indexNames(d, 'teams')).to.deep.equal(['teams_live']);
  });

  it('keeps the rows of a referencing table when the rebuild runs in Transactions.schemaChange()', async () => {
    const d = await driver();
    await teamsWithGroups(d);

    await d.Transactions.schemaChange(() => d.schema().alterTable('teams', (table) => table.dropUnique(['slug'])).execute());

    expect(await rows(d, 'groups')).to.deep.equal([
      { id: 10, team_id: 1 },
      { id: 20, team_id: 2 },
    ]);
    expect(await indexNames(d, 'teams')).to.deep.equal([]);
    expect(await d.foreignKeysEnforced()).to.eq(true);
  });

  it('rolls the rebuild back when run throws, and turns foreign keys back on', async () => {
    const d = await driver();
    await teamsWithGroups(d);

    await expect(
      d.Transactions.schemaChange(async () => {
        await d.schema().alterTable('teams', (table) => table.dropUnique(['slug']));
        throw new Error('later step failed');
      }),
    ).to.be.rejectedWith('later step failed');

    expect(await indexNames(d, 'teams')).to.deep.equal(['sqlite_autoindex_teams_1']);
    expect(await rows(d, 'groups')).to.have.length(2);
    expect(await d.foreignKeysEnforced()).to.eq(true);
  });

  it('rolls back a change that leaves a row without its parent', async () => {
    const d = await driver();
    await teamsWithGroups(d);

    await expect(d.Transactions.schemaChange(() => sql(d, 'INSERT INTO groups (id, team_id) VALUES (30, 999)'))).to.be.rejectedWith(OrmException, 'groups');

    expect(await rows(d, 'groups')).to.have.length(2);
    expect(await d.foreignKeysEnforced()).to.eq(true);
  });

  it('refuses inside a transaction while foreign keys are on, and runs as a savepoint while they are off', async () => {
    const enforcing = await driver();
    await teamsWithGroups(enforcing);
    let ran = false;

    await expect(
      enforcing.transaction(() =>
        enforcing.Transactions.schemaChange(async () => {
          ran = true;
        }),
      ),
    ).to.be.rejectedWith(NotSupported, 'sqlite turns foreign keys off only outside a transaction: run the schema change outside one (a migration with transaction = false)');
    expect(ran).to.eq(false);
    await enforcing.disconnect();

    const plain = await driver({});
    const result = await plain.transaction(() => plain.Transactions.schemaChange(() => plain.schema().alterTable('teams', (table) => table.dropUnique(['slug'])).execute().then(() => 'done')));

    expect(result).to.eq('done');
    expect(await indexNames(plain, 'teams')).to.deep.equal([]);
  });

  it('refuses when foreign keys still read on after it turned them off', async () => {
    const d = await driver();
    await teamsWithGroups(d);
    sinon.stub(d, 'foreignKeysEnforced').resolves(true);
    let ran = false;

    await expect(
      d.Transactions.schemaChange(async () => {
        ran = true;
      }),
    ).to.be.rejectedWith(NotSupported, 'sqlite could not turn foreign keys off: another transaction is open on the connection');
    expect(ran).to.eq(false);
  });

  it('keeps foreign keys on for a transaction queued behind the change', async () => {
    const d = await driver();
    await teamsWithGroups(d);
    const change = d.Transactions.schemaChange(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const queued = d.transaction(() => sql(d, 'INSERT INTO groups (id, team_id) VALUES (30, 999)'));

    await change;
    await expect(queued).to.be.rejected;
    expect(await read(d, 'PRAGMA foreign_key_check')).to.deep.equal([]);
    expect(await d.foreignKeysEnforced()).to.eq(true);
  });

  it('keeps foreign keys on for a statement issued while the change runs', async () => {
    const d = await driver();
    await teamsWithGroups(d);
    const change = d.Transactions.schemaChange(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const plain = sql(d, 'INSERT INTO groups (id, team_id) VALUES (31, 999)');

    await change;
    await expect(plain).to.be.rejected;
    expect(await d.foreignKeysEnforced()).to.eq(true);
  });

  it('leaves foreign keys off on a connection that does not enforce them', async () => {
    const d = await driver({});
    await teamsWithGroups(d);

    expect(await d.Transactions.schemaChange(() => d.schema().alterTable('teams', (table) => table.dropUnique(['slug'])).execute().then(() => 'done'))).to.eq('done');

    expect(await d.foreignKeysEnforced()).to.eq(false);
  });

  it('refuses dropUnique() on a referenced table inside a transaction while foreign keys are on', async () => {
    const d = await driver();
    await teamsWithGroups(d);

    await expect(d.transaction(() => d.schema().alterTable('teams', (table) => table.dropUnique(['slug'])).execute())).to.be.rejectedWith(NotSupported, 'sqlite cannot rebuild teams while foreign keys are enforced: groups references it');

    expect(await indexNames(d, 'teams')).to.deep.equal(['sqlite_autoindex_teams_1']);
    expect(await rows(d, 'groups')).to.have.length(2);
  });
});
