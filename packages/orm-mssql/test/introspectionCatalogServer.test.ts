/**
 * tableInfo / tableIndexes / tableForeignKeys asked for another database of the server, against a live SQL Server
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

const OWN = 'v4_ox_35_own';
const OTHER = 'v4_ox_35_other';
// SQL Server derives the data file names from it, which rules out a `?`; the statement tests cover one
const ODD = 'v4_ox_35 q.x]';
const MISSING = 'v4_ox_35_missing';
const CONNECTION = 'mssql-introspection-catalog';
const SERVER = { Host: 'localhost', User: 'sa', Password: 'yourStrong(!)Password', Options: { TrustServerCertificate: true, Schema: 'dbo' } };

const quoted = (name: string) => `[${name.replace(/]/g, ']]')}]`;
const dropDatabase = (name: string) => `IF DB_ID(N'${name}') IS NOT NULL DROP DATABASE ${quoted(name)}`;

class CatalogServerConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-mssql', Name: CONNECTION, Database: OWN, ...SERVER }] },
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

describe('mssql introspection of another database (live server)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  const created: string[] = [];

  const driver = () => {
    const connection = orm?.Connections.get(CONNECTION);
    if (!connection) throw new Error(`no connection ${CONNECTION}`);
    return connection;
  };
  const columns = async (table: string, catalog?: string) => {
    const info = await driver().schema().tableInfo(table, catalog);
    return info === null ? null : info.map((c) => [c.Name, c.PrimaryKey, c.Unique, c.AutoIncrement, String(c.Schema)]);
  };
  const indexes = async (table: string, catalog?: string) => (await driver().schema().tableIndexes(table, catalog)).map((i) => [i.columns, i.unique, i.primary]);
  const keys = async (table: string, catalog?: string) => (await driver().schema().tableForeignKeys(table, catalog)).map((k) => [k.name, k.column, k.table, k.references]);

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

    await run(OWN, 'CREATE TABLE p (Id INT IDENTITY(1,1) PRIMARY KEY, A INT NOT NULL UNIQUE); CREATE TABLE pc (Id INT PRIMARY KEY, ParentId INT CONSTRAINT pc_parent_own REFERENCES p(Id))');
    for (const name of [OTHER, ODD]) {
      await run(
        name,
        'CREATE TABLE p (Id INT NOT NULL PRIMARY KEY, B NVARCHAR(10) NOT NULL UNIQUE, C INT NULL); CREATE INDEX p_c ON p (C, B); ' +
          'CREATE TABLE pc (Id INT PRIMARY KEY, RefId INT CONSTRAINT pc_ref_other REFERENCES p(Id)); CREATE TABLE only_other (Id INT IDENTITY(1,1) PRIMARY KEY)',
      );
      // the same table name in a second schema: the identity read must match the schema too
      await run(name, 'CREATE SCHEMA s2');
      await run(name, 'CREATE TABLE s2.only_other (Id INT PRIMARY KEY, Z INT)');
    }

    DI.clearCache();
    DI.register(CatalogServerConf).as(Configuration);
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
      DI.unregister(CatalogServerConf);
      DI.clearCache();
    }
  });

  const OWN_P = (schema: string) => [
    ['Id', true, false, true, schema],
    ['A', false, true, false, schema],
  ];
  const OTHER_P = (schema: string) => [
    ['Id', true, false, false, schema],
    ['B', false, true, false, schema],
    ['C', false, false, false, schema],
  ];

  it('reads the connection database without a catalog and with its own name', async () => {
    for (const catalog of [undefined, OWN]) {
      expect(await columns('p', catalog)).to.deep.equal(OWN_P(OWN));
      expect(await indexes('p', catalog)).to.have.deep.members([
        [['Id'], true, true],
        [['A'], true, false],
      ]);
      expect(await keys('pc', catalog)).to.deep.equal([['pc_parent_own', 'ParentId', 'p', 'Id']]);
      expect(await columns('only_other', catalog)).to.equal(null);
    }
  });

  it('reads the columns, indexes and keys of another database', async () => {
    expect(await columns('p', OTHER)).to.deep.equal(OTHER_P(OTHER));
    expect(await indexes('p', OTHER)).to.have.deep.members([
      [['Id'], true, true],
      [['B'], true, false],
      [['C', 'B'], false, false],
    ]);
    expect(await keys('pc', OTHER)).to.deep.equal([['pc_ref_other', 'RefId', 'p', 'Id']]);
    expect(await columns('pc', OTHER)).to.deep.equal([
      ['Id', true, false, false, OTHER],
      ['RefId', false, false, false, OTHER],
    ]);
  });

  it('reads a table only another database holds, with its identity column', async () => {
    expect(await columns('only_other', OTHER)).to.deep.equal([['Id', true, false, true, OTHER]]);
    expect(await indexes('only_other', OTHER)).to.deep.equal([[['Id'], true, true]]);
    expect(await indexes('only_other', OWN)).to.deep.equal([]);
  });

  it('reads another database whose name holds a space, a dot and a ]', async () => {
    expect(await columns('p', ODD)).to.deep.equal(OTHER_P(ODD));
    expect(await indexes('p', ODD)).to.have.length(3);
    expect(await keys('pc', ODD)).to.deep.equal([['pc_ref_other', 'RefId', 'p', 'Id']]);
    expect(await columns('only_other', ODD)).to.deep.equal([['Id', true, false, true, ODD]]);
  });

  it('reads a database that does not exist as no table', async () => {
    expect(await columns('p', MISSING)).to.equal(null);
    expect(await indexes('p', MISSING)).to.deep.equal([]);
    expect(await keys('pc', MISSING)).to.deep.equal([]);
  });
});
