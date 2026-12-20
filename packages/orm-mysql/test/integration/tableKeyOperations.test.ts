/**
 * dropUnique() against a live MySQL server, in a database of its own (`tl02b6_<random>`, dropped afterwards).
 * Connection settings come from ORM_TEST_MYSQL_* (see README).
 */
import { DI } from '@spinajs/di';
import { OrmException, QueryContext } from '@spinajs/orm';
import '@spinajs/log';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import net from 'node:net';
import { randomUUID } from 'node:crypto';

import { MySqlOrmDriver } from '../../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const SERVER = {
  Host: process.env.ORM_TEST_MYSQL_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306),
  User: process.env.ORM_TEST_MYSQL_USER ?? 'root',
  Password: process.env.ORM_TEST_MYSQL_PASSWORD ?? 'root',
};
const DATABASE = `tl02b6_${randomUUID().slice(0, 8)}`;

function reachable(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: SERVER.Host, port: SERVER.Port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

describe('mysql dropUnique() (integration)', function () {
  this.timeout(60000);

  let admin: MySqlOrmDriver | undefined;
  let driver: MySqlOrmDriver;
  const sql = (statement: string) => driver.executeOnDb(statement, [], QueryContext.Schema);
  const uniqueNames = async (table: string) => (await driver.schema().tableIndexes(table)).filter((i) => i.unique && !i.primary).map((i) => i.name).sort();

  before(async function () {
    if (!(await reachable())) {
      console.warn(`      MySQL at ${SERVER.Host}:${SERVER.Port} is unreachable, suite skipped`);
      this.skip();
    }

    admin = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'tl02b6-admin', Driver: 'orm-driver-mysql', ...SERVER, Database: 'mysql' }]);
    await admin.connect();
    await admin.schema().createDatabase(DATABASE);
    driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'tl02b6', Driver: 'orm-driver-mysql', ...SERVER, Database: DATABASE }]);
    await driver.connect();
  });

  after(async () => {
    if (!admin) return;
    await driver?.disconnect();
    await admin.executeOnDb(`DROP DATABASE IF EXISTS \`${DATABASE}\``, [], QueryContext.Schema);
    await admin.disconnect();
  });

  it('drops the index of a unique column', async () => {
    await driver.schema().createTable('tk_column', (table) => {
      table.int('id').primaryKey().autoIncrement();
      table.string('slug', 64).unique();
    });
    expect(await uniqueNames('tk_column')).to.deep.equal(['slug']);

    await driver.schema().alterTable('tk_column', (table) => table.dropUnique(['slug']));

    expect(await uniqueNames('tk_column')).to.deep.equal([]);
    await sql("INSERT INTO tk_column (slug) VALUES ('same'), ('same')");
  });

  it('drops a composite unique index over the columns in order, and refuses them out of order', async () => {
    await sql('CREATE TABLE tk_composite (id INT AUTO_INCREMENT PRIMARY KEY, a INT, b INT, UNIQUE KEY tk_composite_ab (a, b))');

    await expect(driver.schema().alterTable('tk_composite', (table) => table.dropUnique(['b', 'a']))).to.be.rejectedWith(OrmException, 'table tk_composite has no unique key over (b, a)');
    expect(await uniqueNames('tk_composite')).to.deep.equal(['tk_composite_ab']);

    await driver.schema().alterTable('tk_composite', (table) => table.dropUnique(['a', 'b']));
    expect(await uniqueNames('tk_composite')).to.deep.equal([]);
  });

  it('never drops the primary key', async () => {
    await sql('CREATE TABLE tk_primary (id INT PRIMARY KEY)');

    await expect(driver.schema().alterTable('tk_primary', (table) => table.dropUnique(['id']))).to.be.rejectedWith(OrmException, 'table tk_primary has no unique key over (id)');
    expect((await driver.schema().tableIndexes('tk_primary')).filter((i) => i.primary)).to.have.length(1);
  });

  it('drops every unique index over the same column', async () => {
    await sql('CREATE TABLE tk_both (id INT AUTO_INCREMENT PRIMARY KEY, slug VARCHAR(64) UNIQUE, UNIQUE KEY tk_both_slug_extra (slug))');
    expect(await uniqueNames('tk_both')).to.deep.equal(['slug', 'tk_both_slug_extra']);

    await driver.schema().alterTable('tk_both', (table) => table.dropUnique(['slug']));

    expect(await uniqueNames('tk_both')).to.deep.equal([]);
  });

  it('matches no prefix index, no plain index and no key shorter than the columns', async () => {
    await sql('CREATE TABLE tk_other (id INT AUTO_INCREMENT PRIMARY KEY, slug VARCHAR(64), code VARCHAR(64), UNIQUE KEY tk_other_slug_prefix (slug(8)), KEY tk_other_slug (slug), UNIQUE KEY tk_other_code (code))');
    const before = (await driver.schema().tableIndexes('tk_other')).map((i) => i.name).sort();

    await expect(driver.schema().alterTable('tk_other', (table) => table.dropUnique(['slug']))).to.be.rejectedWith(OrmException, 'table tk_other has no unique key over (slug)');
    await expect(driver.schema().alterTable('tk_other', (table) => table.dropUnique(['code', 'slug']))).to.be.rejectedWith(OrmException, 'table tk_other has no unique key over (code, slug)');

    expect((await driver.schema().tableIndexes('tk_other')).map((i) => i.name).sort()).to.deep.equal(before);
  });
});
