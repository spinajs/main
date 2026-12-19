import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm, QueryContext } from '@spinajs/orm';
import '@spinajs/log';
import { expect } from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

const SCHEMA = 'catalog_s';

const sqlite = () => db().Connections.get('sqlite') as SqliteOrmDriver;
const run = (stmt: string) => sqlite().executeOnDb(stmt, [], QueryContext.Schema);

describe('sqlite schemaExists() and tablesIn(), where a schema is an attached database', function () {
  this.timeout(60000);

  before(async () => {
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    DI.register(ConnectionConf).as(Configuration);
    await DI.resolve(Orm);

    await run(`ATTACH DATABASE ':memory:' AS ${SCHEMA}`);
    // AUTOINCREMENT makes sqlite keep its sqlite_sequence table in that database
    await run(`CREATE TABLE ${SCHEMA}.catalog_t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)`);
    await run(`CREATE INDEX ${SCHEMA}.catalog_t_name_idx ON catalog_t (name)`);
    await run(`CREATE VIEW ${SCHEMA}.catalog_v AS SELECT id FROM catalog_t`);
    await run('CREATE TABLE main.catalog_default_t (id INTEGER)');
  });

  after(async () => {
    try {
      await run('DROP TABLE IF EXISTS main.catalog_default_t');
      await run(`DETACH DATABASE ${SCHEMA}`);
    } finally {
      DI.unregister(Configuration, ConnectionConf);
      DI.clearCache();
    }
  });

  it('finds main, temp and an attached database, whatever the case of the name', async () => {
    expect(await sqlite().schema().schemaExists('main')).to.equal(true);
    expect(await sqlite().schema().schemaExists('temp')).to.equal(true);
    expect(await sqlite().schema().schemaExists(SCHEMA)).to.equal(true);
    expect(await sqlite().schema().schemaExists(SCHEMA.toUpperCase())).to.equal(true);
  });

  it('does not find a database that is not attached', async () => {
    expect(await sqlite().schema().schemaExists('no_such_schema')).to.equal(false);
  });

  it('lists the tables and views of an attached database, without its indexes and internal tables', async () => {
    expect([...(await sqlite().schema().tablesIn(SCHEMA))].sort()).to.deep.equal(['catalog_t', 'catalog_v']);
    expect([...(await sqlite().schema().tablesIn(SCHEMA.toUpperCase()))].sort()).to.deep.equal(['catalog_t', 'catalog_v']);
  });

  it('lists main without a schema', async () => {
    expect([...(await sqlite().schema().tablesIn())]).to.deep.equal(['catalog_default_t']);
  });

  it('lists the tables of temp', async () => {
    await run('CREATE TEMP TABLE catalog_tmp (id INTEGER)');
    try {
      expect([...(await sqlite().schema().tablesIn('temp'))]).to.deep.equal(['catalog_tmp']);
    } finally {
      await run('DROP TABLE IF EXISTS temp.catalog_tmp');
    }
  });

  it('lists a virtual table without its shadow tables', async () => {
    await run(`ATTACH DATABASE ':memory:' AS catalog_vt`);
    try {
      await run('CREATE VIRTUAL TABLE catalog_vt.catalog_f USING fts5(body)');
      await run('CREATE VIRTUAL TABLE catalog_vt.catalog_r USING rtree(id, x0, x1)');

      expect([...(await sqlite().schema().tablesIn('catalog_vt'))].sort()).to.deep.equal(['catalog_f', 'catalog_r']);
    } finally {
      await run('DETACH DATABASE catalog_vt');
    }
  });

  it('lists nothing for a database that is not attached', async () => {
    expect((await sqlite().schema().tablesIn('no_such_schema')).size).to.equal(0);
  });

  for (const [what, schema] of [
    ['main', undefined],
    ['an attached database', SCHEMA],
    ['a database that is not attached', 'no_such_schema'],
  ] as const) {
    it(`reads the tables of ${what} in one statement`, async () => {
      const driver = sqlite();
      const statements: string[] = [];
      const executeOnDb = driver.executeOnDb.bind(driver);
      driver.executeOnDb = (stmt: string, params: unknown[], context: QueryContext) => {
        statements.push(stmt);
        return executeOnDb(stmt, params, context);
      };

      try {
        await driver.schema().tablesIn(schema);
      } finally {
        driver.executeOnDb = executeOnDb;
      }

      expect(statements).to.have.length(1);
    });
  }
});
