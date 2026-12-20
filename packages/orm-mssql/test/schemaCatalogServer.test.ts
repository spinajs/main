/**
 * schemaExists() and tablesIn() against a live SQL Server ( docker compose --profile test up -d mssql ), where a schema
 * is a schema of the connection's database. Without a server the suite prints one line and is skipped;
 * ORM_TEST_REQUIRE_MSSQL=1 makes a missing server fail it.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Orm, QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import mssql from 'mssql';
import 'mocha';
import { randomBytes } from 'node:crypto';
import { MsSqlOrmDriver } from '../src/index.js';

const DATABASE = `orm_catalog_${randomBytes(4).toString('hex')}`;
const SCHEMA = 'catalog_s';
const SERVER = { Host: 'localhost', User: 'sa', Password: 'yourStrong(!)Password' };

const dropDatabase = (name: string) => `IF DB_ID(N'${name}') IS NOT NULL DROP DATABASE [${name}]`;

class CatalogConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: {
          StrictTableCheck: false,
          Connections: [{ Driver: 'orm-driver-mssql', Name: 'mssql-catalog', Database: DATABASE, ...SERVER, Options: { TrustServerCertificate: true } }],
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

describe('mssql schemaExists() and tablesIn() (live server)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  let created = false;

  const driver = () => orm!.Connections.get('mssql-catalog') as MsSqlOrmDriver;

  before(async function () {
    try {
      await run('master', `${dropDatabase(DATABASE)}; CREATE DATABASE [${DATABASE}]`);
      created = true;
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MSSQL === '1') {
        throw err;
      }

      console.warn(`      MSSQL at localhost is unreachable, suite skipped (set ORM_TEST_REQUIRE_MSSQL=1 to fail instead): ${(err as Error).message}`);
      this.skip();
    }

    await run(DATABASE, `CREATE SCHEMA ${SCHEMA}`);
    await run(DATABASE, `CREATE TABLE ${SCHEMA}.catalog_t (Id INT PRIMARY KEY, Name NVARCHAR(64)); CREATE INDEX catalog_t_name_idx ON ${SCHEMA}.catalog_t (Name); CREATE SEQUENCE ${SCHEMA}.catalog_seq`);
    await run(DATABASE, `CREATE VIEW ${SCHEMA}.catalog_v AS SELECT Id FROM ${SCHEMA}.catalog_t`);
    await run(DATABASE, 'CREATE TABLE dbo.catalog_default_t (Id INT)');

    DI.clearCache();
    DI.register(CatalogConf).as(Configuration);
    DI.register(MsSqlOrmDriver).as('orm-driver-mssql');
    orm = await DI.resolve(Orm);
  });

  after(async () => {
    try {
      await orm?.dispose();
    } finally {
      if (created) {
        await run(DATABASE, `DROP VIEW IF EXISTS ${SCHEMA}.catalog_v; DROP TABLE IF EXISTS ${SCHEMA}.catalog_t; DROP SEQUENCE IF EXISTS ${SCHEMA}.catalog_seq`);
        await run(DATABASE, `DROP SCHEMA IF EXISTS ${SCHEMA}`);
        await run('master', dropDatabase(DATABASE));
      }
      DI.unregister(CatalogConf);
      DI.clearCache();
    }
  });

  it('finds an existing schema', async () => {
    expect(await driver().schema().schemaExists(SCHEMA)).to.equal(true);
    expect(await driver().schema().schemaExists('dbo')).to.equal(true);
  });

  it('does not find an unknown schema', async () => {
    expect(await driver().schema().schemaExists('no_such_schema')).to.equal(false);
  });

  it('lists the tables and views of a schema, without its indexes and sequences', async () => {
    expect([...(await driver().schema().tablesIn(SCHEMA))].sort()).to.deep.equal(['catalog_t', 'catalog_v']);
  });

  it("lists the database user's default schema without a schema", async () => {
    expect([...(await driver().schema().tablesIn())]).to.deep.equal(['catalog_default_t']);
  });

  it('lists nothing for an unknown schema', async () => {
    expect((await driver().schema().tablesIn('no_such_schema')).size).to.equal(0);
  });

  it('reads the tables in one statement', async () => {
    const connection = driver();
    const statements: string[] = [];
    const executeOnDb = connection.executeOnDb.bind(connection);
    connection.executeOnDb = (stmt: string, params: unknown[], context: QueryContext) => {
      statements.push(stmt);
      return executeOnDb(stmt, params, context);
    };

    try {
      await connection.schema().tablesIn(SCHEMA);
    } finally {
      connection.executeOnDb = executeOnDb;
    }

    expect(statements).to.have.length(1);
  });
});
