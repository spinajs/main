/**
 * schema().tableExists() on a connection that sets Options.Schema, against a live SQL Server
 * ( docker compose --profile test up -d mssql ). Without a server the suite prints one line and is skipped;
 * ORM_TEST_REQUIRE_MSSQL=1 makes a missing server fail it.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Orm } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import mssql from 'mssql';
import 'mocha';
import { MsSqlOrmDriver } from '../src/index.js';

const OWN = 'v4_ox_75_own';
const OTHER = 'v4_ox_75_other';
const SERVER = { Host: 'localhost', User: 'sa', Password: 'yourStrong(!)Password' };
const TABLES = ['dbo_only', 'app_only', 'both_schemas', 's2_only'];

const dropDatabase = (name: string) => `IF DB_ID(N'${name}') IS NOT NULL DROP DATABASE [${name}]`;

class SchemaConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: {
          StrictTableCheck: false,
          Connections: [
            { Driver: 'orm-driver-mssql', Name: 'mssql-exists-no-schema', Database: OWN, ...SERVER, Options: { TrustServerCertificate: true } },
            { Driver: 'orm-driver-mssql', Name: 'mssql-exists-app', Database: OWN, ...SERVER, Options: { TrustServerCertificate: true, Schema: 'app' } },
          ],
        },
      },
      (target: unknown, source: unknown) => (Array.isArray(target) ? target.concat(source) : undefined),
    );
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

describe('mssql tableExists on a connection with a schema (live server)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  const created: string[] = [];

  const driver = (name: string) => orm!.Connections.get(name)!;
  const answers = async (connection: string, database?: string) => {
    const result: Record<string, boolean> = {};
    for (const table of TABLES) result[table] = await driver(connection).schema().tableExists(table, database);
    return result;
  };

  before(async function () {
    try {
      await run('master', `${dropDatabase(OWN)}; CREATE DATABASE [${OWN}]`);
      created.push(OWN);
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MSSQL === '1') {
        throw err;
      }

      console.warn(`      MSSQL at localhost is unreachable, suite skipped (set ORM_TEST_REQUIRE_MSSQL=1 to fail instead): ${(err as Error).message}`);
      this.skip();
    }

    await run('master', `${dropDatabase(OTHER)}; CREATE DATABASE [${OTHER}]`);
    created.push(OTHER);

    for (const name of [OWN, OTHER]) {
      await run(name, 'CREATE SCHEMA app');
      await run(name, 'CREATE SCHEMA s2');
      await run(name, 'CREATE TABLE dbo.dbo_only (Id INT); CREATE TABLE app.app_only (Id INT); CREATE TABLE dbo.both_schemas (Id INT); CREATE TABLE app.both_schemas (Id INT); CREATE TABLE s2.s2_only (Id INT)');
    }

    DI.clearCache();
    DI.register(SchemaConf).as(Configuration);
    DI.register(MsSqlOrmDriver).as('orm-driver-mssql');
    orm = await DI.resolve(Orm);
  });

  after(async () => {
    try {
      await orm?.dispose();
    } finally {
      for (const name of created.reverse()) {
        await run('master', dropDatabase(name));
      }
      DI.unregister(SchemaConf);
      DI.clearCache();
    }
  });

  it('finds a table only in the schema the connection queries', async () => {
    const expected = { dbo_only: false, app_only: true, both_schemas: true, s2_only: false };

    expect(await answers('mssql-exists-app')).to.deep.equal(expected);
    expect(await answers('mssql-exists-app', OWN)).to.deep.equal(expected);
    expect(await answers('mssql-exists-app', OTHER)).to.deep.equal(expected);
  });

  it('answers as the connection can read the table', async () => {
    for (const table of TABLES) {
      const readable = await driver('mssql-exists-app')
        .select()
        .from(table)
        .then(
          () => true,
          () => false,
        );
      expect(await driver('mssql-exists-app').schema().tableExists(table), table).to.equal(readable);
    }
  });

  it('finds a table in any schema on a connection without a schema, as before', async () => {
    const expected = { dbo_only: true, app_only: true, both_schemas: true, s2_only: true };

    expect(await answers('mssql-exists-no-schema')).to.deep.equal(expected);
    expect(await answers('mssql-exists-no-schema', OWN)).to.deep.equal(expected);
    expect(await answers('mssql-exists-no-schema', OTHER)).to.deep.equal(expected);
  });
});
