/**
 * The session collation of a pooled connection against a live MySQL: without `Encoding`, the server's default
 * collation for utf8mb4, so a CAST(… AS CHAR) compares with a column created with the server's defaults.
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

describe('mysql session collation (integration)', function () {
  this.timeout(60000);

  const database = `orm_collation_${randomUUID().slice(0, 8)}`;
  let admin: MySqlOrmDriver;
  let driver: MySqlOrmDriver;
  let serverDefault: string;

  before(async () => {
    admin = await driverOn('mysql');
    await admin.schema().createDatabase(database);
    driver = await driverOn(database);
    ({ c: serverDefault } = await one<{ c: string }>(driver, "SELECT DEFAULT_COLLATE_NAME AS c FROM information_schema.CHARACTER_SETS WHERE CHARACTER_SET_NAME = 'utf8mb4'"));
    // Columns as a CREATE TABLE without COLLATE makes them: the database's, here the server's default.
    await driver.executeOnDb('CREATE TABLE coll_t (id VARCHAR(16) PRIMARY KEY, n INT, rid VARCHAR(16))', [], QueryContext.Schema);
    await driver.insert().into('coll_t').values([{ id: 'a', n: 1, rid: '1' }, { id: 'b', n: 2, rid: '9' }]);
  });

  after(async () => {
    await driver?.disconnect();
    await admin?.executeOnDb(`DROP DATABASE IF EXISTS \`${database}\``, [], QueryContext.Schema);
    await admin?.disconnect();
  });

  it("uses the server's default utf8mb4 collation on a pooled connection", async () => {
    expect((await one<{ c: string }>(driver, 'SELECT @@collation_connection AS c')).c).to.equal(serverDefault);
  });

  it('compares a column cast to text with a text column', async () => {
    const rows = await driver.select().select('id').from('coll_t').whereColumn('rid', '=', Wrapper.Text('n')).asRaw<{ id: string }[]>();

    expect(rows.map((r) => r.id)).to.deep.equal(['a']);
  });

  it("uses the server's default utf8mb4 collation on a dedicated connection", async () => {
    const dedicated = await driver.openDedicatedConnection();
    try {
      const [rows] = await dedicated.query('SELECT @@collation_connection AS c');
      expect((rows as { c: string }[])[0].c).to.equal(serverDefault);
    } finally {
      await dedicated.end();
    }
  });

  it('keeps the collation an explicit Encoding names', async () => {
    const explicit = await driverOn(database, { Encoding: 'UTF8MB4_UNICODE_CI' });
    try {
      expect((await one<{ c: string }>(explicit, 'SELECT @@collation_connection AS c')).c).to.equal('utf8mb4_unicode_ci');
    } finally {
      await explicit.disconnect();
    }
  });
});
