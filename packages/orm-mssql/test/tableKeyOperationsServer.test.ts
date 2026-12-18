/**
 * dropUnique() on SQL Server. The first suite pins the statements with the server taken out; the second runs against a
 * live server, in a database of its own ( docker compose --profile test up -d mssql ). Without a server that suite
 * prints one line and is skipped; ORM_TEST_REQUIRE_MSSQL=1 makes a missing server fail it.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Orm, OrmDriver, OrmException, TransactionCallback } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import mssql from 'mssql';
import 'mocha';
import { MsSqlOrmDriver } from '../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** The real driver with the server taken out: `t` has a unique constraint, a unique index and a filtered unique index over `slug`. */
class RecordingMsSqlDriver extends MsSqlOrmDriver {
  public statements: Array<[string, unknown[]]> = [];

  public async executeOnDb(stmt: string, params: unknown[]): Promise<unknown> {
    this.statements.push([stmt, params]);
    if (stmt.includes('FROM sys.index_columns') || stmt.includes('JOIN sys.index_columns')) {
      return [
        { name: 'UQ__t__32DD1E4C', col: 'slug', is_unique: true, is_primary: false },
        { name: 'ix', col: 'slug', is_unique: true, is_primary: false },
        { name: 'ix_live', col: 'slug', is_unique: true, is_primary: false },
      ];
    }
    if (stmt.includes('has_filter = 1')) return [{ name: 'ix_live' }];
    if (stmt.includes('sys.key_constraints')) return params[0] === 'UQ__t__32DD1E4C' ? [{ found: 1 }] : [];
    return [];
  }

  public async transaction<R>(cb: TransactionCallback<R>): Promise<R> {
    return cb(this);
  }

  public async connect(): Promise<OrmDriver> {
    return this;
  }

  public async disconnect(): Promise<OrmDriver> {
    return this;
  }
}

describe('mssql dropUnique() (statements)', () => {
  it('drops a constraint with ALTER TABLE and an index with DROP INDEX in the connection schema, and leaves the filtered index', async () => {
    const driver = await DI.child().resolve(RecordingMsSqlDriver, [{ Name: 'mssql-keys', Driver: 'orm-driver-mssql', Database: 'own', Options: { Schema: 'app' } }]);

    await driver.schema().alterTable('t', (table) => table.dropUnique(['slug']));

    expect(driver.statements.filter(([stmt]) => !stmt.startsWith('SELECT')).map(([stmt]) => stmt)).to.deep.equal(['ALTER TABLE [app].[t] DROP CONSTRAINT [UQ__t__32DD1E4C]', 'DROP INDEX [ix] ON [app].[t]']);
    expect(driver.statements.filter(([stmt]) => stmt.includes('sys.key_constraints')).map(([, params]) => params)).to.deep.equal([
      ['UQ__t__32DD1E4C', 'app', 't'],
      ['ix', 'app', 't'],
    ]);
  });
});

const DATABASE = 'spinajs_tl02b6';
const CONNECTION = 'mssql-table-keys-server';
const SERVER = { Host: 'localhost', User: 'sa', Password: 'yourStrong(!)Password', Options: { TrustServerCertificate: true, Schema: 'dbo' } };
const DROP_DATABASE = `IF DB_ID(N'${DATABASE}') IS NOT NULL BEGIN ALTER DATABASE [${DATABASE}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DATABASE}]; END`;

class TableKeysConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.Config.logger = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
    this.Config.db = { ...(this.Config.db as object), StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-mssql', Name: CONNECTION, Database: DATABASE, ...SERVER }] };
  }
}

const run = async (database: string, statement: string) => {
  const pool = await new mssql.ConnectionPool({ server: SERVER.Host, user: SERVER.User, password: SERVER.Password, database, options: { trustServerCertificate: true } }).connect();
  try {
    await pool.request().query(statement);
  } finally {
    await pool.close();
  }
};

describe('mssql dropUnique() (live server)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  let created = false;

  const connection = () => {
    const driver = orm?.Connections.get(CONNECTION);
    if (!driver) throw new Error(`no connection ${CONNECTION}`);
    return driver;
  };
  const uniqueNames = async (table: string) => {
    const indexes = await connection().tableIndexes?.(table);
    if (indexes === undefined) throw new Error('the driver reads no indexes');
    return indexes.filter((i) => i.unique && !i.primary).map((i) => i.name).sort();
  };

  before(async function () {
    try {
      await run('master', `${DROP_DATABASE}; CREATE DATABASE [${DATABASE}]`);
      created = true;
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MSSQL === '1') {
        throw err;
      }

      console.warn(`      MSSQL at localhost is unreachable, suite skipped (set ORM_TEST_REQUIRE_MSSQL=1 to fail instead): ${(err as Error).message}`);
      this.skip();
    }

    await run(DATABASE, 'CREATE TABLE [tk_column] ([id] INT IDENTITY PRIMARY KEY, [slug] NVARCHAR(64) NULL CONSTRAINT [tk_column_slug_key] UNIQUE)');
    await run(DATABASE, 'CREATE TABLE [tk_composite] ([id] INT IDENTITY PRIMARY KEY, [a] INT, [b] INT); CREATE UNIQUE INDEX [tk_composite_ab] ON [tk_composite] ([a], [b])');
    await run(DATABASE, 'CREATE TABLE [tk_primary] ([id] INT PRIMARY KEY)');
    await run(DATABASE, 'CREATE TABLE [tk_both] ([id] INT IDENTITY PRIMARY KEY, [slug] NVARCHAR(64) NULL UNIQUE); CREATE UNIQUE INDEX [tk_both_slug_extra] ON [tk_both] ([slug])');
    await run(
      DATABASE,
      'CREATE TABLE [tk_partial] ([id] INT IDENTITY PRIMARY KEY, [slug] NVARCHAR(64) NULL UNIQUE, [deleted_at] DATETIME2 NULL); CREATE UNIQUE INDEX [tk_partial_live] ON [tk_partial] ([slug]) WHERE [deleted_at] IS NULL',
    );
    await run(DATABASE, 'CREATE TABLE [tk_refused] ([id] INT IDENTITY PRIMARY KEY, [slug] NVARCHAR(64) NULL CONSTRAINT [tk_refused_slug_key] UNIQUE, [code] NVARCHAR(64) NULL)');
    await run(DATABASE, 'CREATE TABLE [tk_other] ([id] INT IDENTITY PRIMARY KEY, [slug] NVARCHAR(64) NULL, [code] NVARCHAR(64) NULL); CREATE INDEX [tk_other_slug] ON [tk_other] ([slug]); CREATE UNIQUE INDEX [tk_other_code] ON [tk_other] ([code])');
    DI.clearCache();
    DI.register(TableKeysConf).as(Configuration);
    DI.register(MsSqlOrmDriver).as('orm-driver-mssql');
    orm = await DI.resolve(Orm);
  });

  after(async () => {
    await orm?.dispose();
    if (created) await run('master', DROP_DATABASE);
    DI.unregister(TableKeysConf);
    DI.clearCache();
  });

  it('drops the constraint of a unique column', async () => {
    await connection().schema().alterTable('tk_column', (table) => table.dropUnique(['slug']));

    expect(await uniqueNames('tk_column')).to.deep.equal([]);
    await run(DATABASE, "INSERT INTO [tk_column] ([slug]) VALUES ('same'), ('same')");
  });

  it('drops a composite unique index over the columns in order, and refuses them out of order', async () => {
    await expect(connection().schema().alterTable('tk_composite', (table) => table.dropUnique(['b', 'a']))).to.be.rejectedWith(OrmException, 'table tk_composite has no unique key over (b, a)');
    expect(await uniqueNames('tk_composite')).to.deep.equal(['tk_composite_ab']);

    await connection().schema().alterTable('tk_composite', (table) => table.dropUnique(['a', 'b']));
    expect(await uniqueNames('tk_composite')).to.deep.equal([]);
  });

  it('never drops the primary key', async () => {
    await expect(connection().schema().alterTable('tk_primary', (table) => table.dropUnique(['id']))).to.be.rejectedWith(OrmException, 'table tk_primary has no unique key over (id)');
  });

  it('drops both a constraint and an extra unique index over the same column', async () => {
    expect(await uniqueNames('tk_both')).to.have.length(2);

    await connection().schema().alterTable('tk_both', (table) => table.dropUnique(['slug']));

    expect(await uniqueNames('tk_both')).to.deep.equal([]);
  });

  it('leaves a filtered unique index, and refuses when it is the only key', async () => {
    await connection().schema().alterTable('tk_partial', (table) => table.dropUnique(['slug']));
    expect(await uniqueNames('tk_partial')).to.deep.equal(['tk_partial_live']);

    await expect(connection().schema().alterTable('tk_partial', (table) => table.dropUnique(['slug']))).to.be.rejectedWith(OrmException, 'table tk_partial has no unique key over (slug)');
    expect(await uniqueNames('tk_partial')).to.deep.equal(['tk_partial_live']);
  });

  it('changes nothing when it refuses', async () => {
    await expect(connection().schema().alterTable('tk_refused', (table) => table.dropUnique(['code']))).to.be.rejectedWith(OrmException, 'table tk_refused has no unique key over (code)');

    expect(await uniqueNames('tk_refused')).to.deep.equal(['tk_refused_slug_key']);
  });

  it('matches no plain index and no key shorter than the columns', async () => {
    const indexes = async () => ((await connection().tableIndexes?.('tk_other')) ?? []).map((i) => i.name).sort();
    const before = await indexes();

    await expect(connection().schema().alterTable('tk_other', (table) => table.dropUnique(['slug']))).to.be.rejectedWith(OrmException, 'table tk_other has no unique key over (slug)');
    await expect(connection().schema().alterTable('tk_other', (table) => table.dropUnique(['code', 'slug']))).to.be.rejectedWith(OrmException, 'table tk_other has no unique key over (code, slug)');

    expect(await indexes()).to.deep.equal(before);
  });
});
