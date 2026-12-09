/**
 * The session collation of a connection against a live MySQL: without `Encoding`, the default collation of a utf8mb4
 * database, so a CAST(… AS CHAR) compares with a column created without COLLATE.
 *
 * Connection settings come from ORM_TEST_MYSQL_* (see README).
 */
import { DI } from '@spinajs/di';
import { QueryContext, Wrapper } from '@spinajs/orm';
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

async function driverOn(database: string, extra: Record<string, unknown> = {}): Promise<MySqlOrmDriver> {
  const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: `collation-${database}-${randomUUID().slice(0, 4)}`, Driver: 'orm-driver-mysql', ...SERVER, Database: database, ...extra }]);
  await driver.connect();
  return driver;
}

const one = async <T>(driver: MySqlOrmDriver, sql: string): Promise<T> => ((await driver.executeOnDb(sql, [], QueryContext.Select)) as T[])[0];

const sessionCollation = async (driver: MySqlOrmDriver) => one<{ session: string; database: string }>(driver, 'SELECT @@collation_connection AS session, @@collation_database AS `database`');

const dedicatedCollation = async (driver: MySqlOrmDriver): Promise<string> => {
  const dedicated = await driver.openDedicatedConnection();
  try {
    const [rows] = await dedicated.query('SELECT @@collation_connection AS c');
    return (rows as { c: string }[])[0].c;
  } finally {
    await dedicated.end();
  }
};

const textCompare = async (driver: MySqlOrmDriver): Promise<string[]> =>
  (await driver.select().select('id').from('coll_t').whereColumn('rid', '=', Wrapper.Text('n')).asRaw<{ id: string }[]>()).map((r) => r.id);

describe('mysql session collation (integration)', function () {
  this.timeout(60000);

  let admin: MySqlOrmDriver;
  const databases: string[] = [];
  const drivers: MySqlOrmDriver[] = [];

  /** A scratch database created with `spec` and a driver on it, holding a table whose columns take the database's collation. */
  async function scratch(spec: string, extra: Record<string, unknown> = {}): Promise<MySqlOrmDriver> {
    const database = `orm_collation_${randomUUID().slice(0, 8)}`;
    await admin.executeOnDb(`CREATE DATABASE \`${database}\` ${spec}`, [], QueryContext.Schema);
    databases.push(database);
    const driver = await driverOn(database, extra);
    drivers.push(driver);
    await driver.executeOnDb('CREATE TABLE coll_t (id VARCHAR(16) PRIMARY KEY, n INT, rid VARCHAR(16))', [], QueryContext.Schema);
    await driver.insert().into('coll_t').values([{ id: 'a', n: 1, rid: '1' }, { id: 'b', n: 2, rid: '9' }]);
    return driver;
  }

  before(async () => {
    admin = await driverOn('mysql');
  });

  after(async () => {
    for (const driver of drivers) {
      await driver.disconnect();
    }
    for (const database of databases) {
      await admin?.executeOnDb(`DROP DATABASE IF EXISTS \`${database}\``, [], QueryContext.Schema);
    }
    await admin?.disconnect();
  });

  describe('on a database with the server defaults', () => {
    let driver: MySqlOrmDriver;

    before(async () => {
      driver = await scratch('');
    });

    it("uses the database's collation on a pooled connection", async () => {
      const { session, database } = await sessionCollation(driver);
      expect(session).to.equal(database);
    });

    it('compares a column cast to text with a text column', async () => {
      expect(await textCompare(driver)).to.deep.equal(['a']);
    });

    it("uses the database's collation on a dedicated connection", async () => {
      expect(await dedicatedCollation(driver)).to.equal((await sessionCollation(driver)).database);
    });
  });

  describe('on a utf8mb4_unicode_ci database', () => {
    let driver: MySqlOrmDriver;

    before(async () => {
      driver = await scratch('CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    });

    it("uses the database's collation on a pooled connection", async () => {
      expect((await sessionCollation(driver)).session).to.equal('utf8mb4_unicode_ci');
    });

    it('compares a column cast to text with a text column', async () => {
      expect(await textCompare(driver)).to.deep.equal(['a']);
    });
  });

  describe('on a latin1 database', () => {
    let driver: MySqlOrmDriver;

    before(async () => {
      driver = await scratch('CHARACTER SET latin1');
    });

    it('keeps the utf8mb4 session collation', async () => {
      expect((await sessionCollation(driver)).session).to.match(/^utf8mb4_/);
    });

    it('compares a column cast to text with a text column', async () => {
      expect(await textCompare(driver)).to.deep.equal(['a']);
    });
  });

  describe('with a charset chosen in the options', () => {
    it('keeps the collation an explicit Encoding names', async () => {
      const driver = await scratch('', { Encoding: 'UTF8MB4_UNICODE_CI' });

      expect((await sessionCollation(driver)).session).to.equal('utf8mb4_unicode_ci');
      expect(await dedicatedCollation(driver)).to.equal('utf8mb4_unicode_ci');
    });

    it('keeps the collation a charset in Options names', async () => {
      const driver = await scratch('', { Options: { charset: 'UTF8MB4_UNICODE_CI' } });

      expect((await sessionCollation(driver)).session).to.equal('utf8mb4_unicode_ci');
      expect(await dedicatedCollation(driver)).to.equal('utf8mb4_unicode_ci');
    });
  });
});
