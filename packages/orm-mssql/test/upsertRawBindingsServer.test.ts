/**
 * An upsert whose update list holds raw entries with bindings, against a live SQL Server, in a database of its own. Without
 * a server the suite prints one line and is skipped; ORM_TEST_REQUIRE_MSSQL=1 makes a missing server fail it. The database
 * is `<ORM_TEST_MSSQL_DATABASE_PREFIX><random>`, `orm_upsert_raw_` by default, and dropped afterwards.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Orm, RawQuery } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import mssql from 'mssql';
import 'mocha';
import { randomUUID } from 'node:crypto';
import { MsSqlOrmDriver } from '../src/index.js';

const DATABASE = `${process.env.ORM_TEST_MSSQL_DATABASE_PREFIX ?? 'orm_upsert_raw_'}${randomUUID().slice(0, 8)}`;
const TABLE = 'raw_rows';
const CONNECTION = 'mssql-upsert-raw';
const SERVER = {
  Host: process.env.ORM_TEST_MSSQL_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_MSSQL_PORT ?? 1433),
  User: process.env.ORM_TEST_MSSQL_USER ?? 'sa',
  Password: process.env.ORM_TEST_MSSQL_PASSWORD ?? 'yourStrong(!)Password',
};
// SINGLE_USER ends the sessions of this run's own database only: its name is random.
const DROP_DATABASE = `IF DB_ID(N'${DATABASE}') IS NOT NULL BEGIN ALTER DATABASE [${DATABASE}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DATABASE}]; END`;

class UpsertRawConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-mssql', Name: CONNECTION, Database: DATABASE, ...SERVER, Options: { TrustServerCertificate: true, Schema: 'dbo' } }] },
      },
      (target: unknown, source: unknown) => (Array.isArray(target) ? target.concat(source) : undefined),
    );
  }
}

const run = async (database: string, statement: string) => {
  const pool = await new mssql.ConnectionPool({ server: SERVER.Host, port: SERVER.Port, user: SERVER.User, password: SERVER.Password, database, options: { trustServerCertificate: true } }).connect();
  try {
    await pool.request().query(statement);
  } finally {
    await pool.close();
  }
};

describe('mssql upsert with raw update entries (live server)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  let created = false;

  const connection = () => {
    const driver = orm?.Connections.get(CONNECTION);
    if (!driver) throw new Error(`no connection ${CONNECTION}`);
    return driver;
  };
  const rows = async () => (await connection().select().from(TABLE).columns(['Id', 'Code', 'Name']).orderBy('Id').asRaw<Array<{ Id: number; Code: string; Name: string }>>()).map((r) => [r.Id, r.Code, r.Name]);
  const upsert = (row: { Id: number; Code: string; Name: string }, update: RawQuery[]) => connection().insert().into(TABLE).values(row).onDuplicate('Id').update(update);

  before(async function () {
    try {
      await run('master', `CREATE DATABASE [${DATABASE}]`);
      created = true;
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MSSQL === '1') {
        throw err;
      }

      console.warn(`      MSSQL at ${SERVER.Host}:${SERVER.Port} is unreachable, suite skipped (set ORM_TEST_REQUIRE_MSSQL=1 to fail instead): ${err instanceof Error ? err.message : String(err)}`);
      this.skip();
    }

    await run(DATABASE, `CREATE TABLE [${TABLE}] ([Id] INT PRIMARY KEY, [Code] NVARCHAR(16) NOT NULL, [Name] NVARCHAR(32) NOT NULL)`);
    DI.clearCache();
    DI.register(UpsertRawConf).as(Configuration);
    DI.register(MsSqlOrmDriver).as('orm-driver-mssql');
    orm = await DI.resolve(Orm);
  });

  beforeEach(async () => {
    await run(DATABASE, `DELETE FROM [${TABLE}]; INSERT INTO [${TABLE}] ([Id], [Code], [Name]) VALUES (1, 'a', 'one')`);
  });

  after(async () => {
    await orm?.dispose();
    if (created) await run('master', DROP_DATABASE);
    DI.unregister(UpsertRawConf);
    DI.clearCache();
  });

  it('a matched row takes the value of a raw entry with one binding', async () => {
    await upsert({ Id: 1, Code: 'a', Name: 'uno' }, [RawQuery.create('[Name] = ?', ['raw'])]);

    expect(await rows()).to.deep.eq([[1, 'a', 'raw']]);
  });

  it('a matched row takes the values of several raw entries, one with two bindings', async () => {
    await upsert({ Id: 1, Code: 'a', Name: 'uno' }, [RawQuery.create('[Code] = ?', ['z']), RawQuery.create('[Name] = CONCAT(?, ?)', ['x', 'y'])]);

    expect(await rows()).to.deep.eq([[1, 'z', 'xy']]);
  });

  it('a matched row takes a raw entry without bindings', async () => {
    await upsert({ Id: 1, Code: 'a', Name: 'uno' }, [RawQuery.create('[Name] = UPPER([Name])')]);

    expect(await rows()).to.deep.eq([[1, 'a', 'ONE']]);
  });

  it('a new row is inserted with its own values', async () => {
    await upsert({ Id: 2, Code: 'b', Name: 'two' }, [RawQuery.create('[Name] = ?', ['raw'])]);

    expect(await rows()).to.deep.eq([
      [1, 'a', 'one'],
      [2, 'b', 'two'],
    ]);
  });
});
