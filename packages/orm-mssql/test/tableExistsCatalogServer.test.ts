/**
 * schema().tableExists(name, database) asked for another database of the server, against a live SQL Server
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

const OWN = 'v4_ox_50_own';
const OTHER = 'v4_ox_50_other';
const ODD = 'v4_ox_50 q.x]';
const MISSING = 'v4_ox_50_missing';
const CONNECTION = 'mssql-table-exists-catalog';
const SERVER = { Host: 'localhost', User: 'sa', Password: 'yourStrong(!)Password' };

const quoted = (name: string) => `[${name.replace(/]/g, ']]')}]`;
const dropDatabase = (name: string) => `IF DB_ID(N'${name}') IS NOT NULL DROP DATABASE ${quoted(name)}`;

class TableExistsConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-mssql', Name: CONNECTION, Database: OWN, ...SERVER, Options: { TrustServerCertificate: true } }] },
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

describe('mssql tableExists of another database (live server)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  const created: string[] = [];

  const exists = (table: string, database?: string) => orm!.Connections.get(CONNECTION)!.schema().tableExists(table, database);

  before(async function () {
    try {
      await run('master', `${dropDatabase(OWN)}; CREATE DATABASE ${quoted(OWN)}`);
      created.push(OWN);
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MSSQL === '1') {
        throw err;
      }

      console.warn(`      MSSQL at localhost is unreachable, suite skipped (set ORM_TEST_REQUIRE_MSSQL=1 to fail instead): ${(err as Error).message}`);
      this.skip();
    }

    for (const name of [OTHER, ODD]) {
      await run('master', `${dropDatabase(name)}; CREATE DATABASE ${quoted(name)}`);
      created.push(name);
    }

    await run(OWN, 'CREATE TABLE own_only (Id INT); CREATE TABLE both_dbs (Id INT)');
    await run(OTHER, 'CREATE TABLE other_only (Id INT); CREATE TABLE both_dbs (Id INT); CREATE TABLE [we]]ird] (Id INT); CREATE TABLE [a.b] (Id INT)');
    await run(ODD, 'CREATE TABLE t (Id INT)');

    DI.clearCache();
    DI.register(TableExistsConf).as(Configuration);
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
      DI.unregister(TableExistsConf);
      DI.clearCache();
    }
  });

  it('reads the connection database without a database and with its own name', async () => {
    expect(await exists('own_only')).to.equal(true);
    expect(await exists('own_only', OWN)).to.equal(true);
    expect(await exists('other_only')).to.equal(false);
    expect(await exists('missing_t', OWN)).to.equal(false);
  });

  it('finds a table of another database', async () => {
    expect(await exists('other_only', OTHER)).to.equal(true);
    expect(await exists('both_dbs', OTHER)).to.equal(true);
    expect(await exists('own_only', OTHER)).to.equal(false);
  });

  it('finds tables whose names hold a ] and a dot', async () => {
    expect(await exists('we]ird', OTHER)).to.equal(true);
    expect(await exists('a.b', OTHER)).to.equal(true);
  });

  it('finds a table of a database whose name holds a space, a dot and a ]', async () => {
    expect(await exists('t', ODD)).to.equal(true);
  });

  it('answers false for a database that does not exist', async () => {
    expect(await exists('own_only', MISSING)).to.equal(false);
  });
});
