/**
 * `schemaExists()` and `tablesIn()` against a live MySQL, where a schema is a database.
 *
 * Connection settings come from ORM_TEST_MYSQL_* (see README).
 */
import { DI } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import '@spinajs/log';
import { expect } from 'chai';
import 'mocha';
import { randomUUID } from 'node:crypto';

import { MySqlOrmDriver } from '../../src/index.js';

const SERVER = {
  Host: process.env.ORM_TEST_MYSQL_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306),
  User: process.env.ORM_TEST_MYSQL_USER ?? 'root',
  Password: process.env.ORM_TEST_MYSQL_PASSWORD ?? 'root',
};

async function driverOn(database: string): Promise<MySqlOrmDriver> {
  const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: `catalog-${database}`, Driver: 'orm-driver-mysql', ...SERVER, Database: database }]);
  await driver.connect();
  return driver;
}

describe('mysql schemaExists() and tablesIn() (integration)', function () {
  this.timeout(60000);

  const own = `orm_catalog_${randomUUID().slice(0, 8)}`;
  const other = `${own}_s`;
  let admin: MySqlOrmDriver;
  let driver: MySqlOrmDriver;
  const run = (sql: string) => admin.executeOnDb(sql, [], QueryContext.Schema);

  before(async () => {
    admin = await driverOn('mysql');
    await admin.schema().createDatabase(own);
    await admin.schema().createDatabase(other);
    await run(`CREATE TABLE \`${other}\`.catalog_t (id INT PRIMARY KEY, name VARCHAR(64), INDEX catalog_t_name_idx (name))`);
    await run(`CREATE VIEW \`${other}\`.catalog_v AS SELECT id FROM \`${other}\`.catalog_t`);
    await run(`CREATE TABLE \`${own}\`.catalog_default_t (id INT)`);
    driver = await driverOn(own);
  });

  after(async () => {
    await driver?.disconnect();
    await admin?.executeOnDb(`DROP DATABASE IF EXISTS \`${other}\``, [], QueryContext.Schema);
    await admin?.executeOnDb(`DROP DATABASE IF EXISTS \`${own}\``, [], QueryContext.Schema);
    await admin?.disconnect();
  });

  it('finds an existing database', async () => {
    expect(await driver.schema().schemaExists(other)).to.equal(true);
    expect(await driver.schema().schemaExists(own)).to.equal(true);
  });

  it('does not find an unknown database', async () => {
    expect(await driver.schema().schemaExists('orm_no_such_database')).to.equal(false);
  });

  it('lists the tables and views of a database, without its indexes', async () => {
    expect([...(await driver.schema().tablesIn(other))].sort()).to.deep.equal(['catalog_t', 'catalog_v']);
  });

  it("lists the connection's database without a schema", async () => {
    expect([...(await driver.schema().tablesIn())]).to.deep.equal(['catalog_default_t']);
  });

  it('lists the database a connection without Options.Database selected with USE', async () => {
    const bare = await DI.child().resolve(MySqlOrmDriver, [{ Name: `catalog-bare-${own}`, Driver: 'orm-driver-mysql', ...SERVER }]);
    await bare.connect();
    try {
      expect((await bare.schema().tablesIn()).size).to.equal(0);
      // one transaction keeps the statements on the connection USE ran on
      const tables = await bare.transaction(async () => {
        await bare.executeOnDb(`USE \`${own}\``, [], QueryContext.Schema);
        return bare.schema().tablesIn();
      });
      expect([...tables]).to.deep.equal(['catalog_default_t']);
    } finally {
      await bare.disconnect();
    }
  });

  it('lists nothing for an unknown database', async () => {
    expect((await driver.schema().tablesIn('orm_no_such_database')).size).to.equal(0);
  });

  it('reads the tables in one statement', async () => {
    const statements: string[] = [];
    const executeOnDb = driver.executeOnDb.bind(driver);
    driver.executeOnDb = (stmt: string, params: unknown[], context: QueryContext) => {
      statements.push(stmt);
      return executeOnDb(stmt, params, context);
    };

    try {
      await driver.schema().tablesIn(other);
    } finally {
      driver.executeOnDb = executeOnDb;
    }

    expect(statements).to.have.length(1);
  });
});
