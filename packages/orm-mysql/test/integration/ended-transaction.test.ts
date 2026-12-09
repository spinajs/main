/**
 * A statement issued after its transaction ended, against a live MySQL (ORM_TEST_MYSQL_*), in a database of its own per
 * run and a pool of ONE connection: the late statement and the next request's transaction compete for it. Skips, with a
 * printed line, when the server does not answer.
 */
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { randomBytes } from 'node:crypto';
import { createConnection, type Connection } from 'mysql2/promise';

import { MySqlOrmDriver } from '../../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const SERVER = {
  host: process.env.ORM_TEST_MYSQL_HOST ?? '127.0.0.1',
  port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306),
  user: process.env.ORM_TEST_MYSQL_USER ?? 'root',
  password: process.env.ORM_TEST_MYSQL_PASSWORD ?? 'root',
};
const DATABASE = `v4_sx_03b_${randomBytes(4).toString('hex')}`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('MySQL statement after its transaction ended (live server, pool of one)', function () {
  this.timeout(30000);

  let admin: Connection | undefined;
  let driver: MySqlOrmDriver | undefined;

  before(async function () {
    try {
      admin = await createConnection({ ...SERVER, connectTimeout: 3000 });
    } catch (err) {
      console.log(`      skipped: no MySQL server at ${SERVER.host}:${SERVER.port} (${err instanceof Error ? err.message : String(err)})`);
      this.skip();
    }
    await admin.query(`CREATE DATABASE \`${DATABASE}\``);
    await admin.query(`CREATE TABLE \`${DATABASE}\`.\`late_statement\` (\`name\` VARCHAR(32) NOT NULL) ENGINE=InnoDB`);
    driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'mysql-ended-transaction', Driver: 'orm-driver-mysql', Host: SERVER.host, Port: SERVER.port, User: SERVER.user, Password: SERVER.password, Database: DATABASE, Pool: { Max: 1 } }]);
    await driver.connect();
  });

  after(async () => {
    await driver?.disconnect();
    try {
      await admin?.query(`DROP DATABASE IF EXISTS \`${DATABASE}\``);
    } finally {
      await admin?.end();
    }
  });

  it("keeps a statement issued after its transaction ended out of the next request's transaction", async () => {
    const d = driver as MySqlOrmDriver;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<unknown> = Promise.resolve();
    await d.transaction(async () => {
      late = gate.then(() => d.executeOnDb("INSERT INTO `late_statement` (`name`) VALUES ('late')", [], QueryContext.Insert));
    });

    await expect(
      d.transaction(async () => {
        release();
        await sleep(100);
        throw new Error('the next request rolls back');
      }),
    ).to.be.rejectedWith('the next request rolls back');
    await late;

    const rows = (await d.executeOnDb('SELECT `name` FROM `late_statement`', [], QueryContext.Select)) as { name: string }[];
    expect(rows.map((r) => r.name)).to.deep.equal(['late']);
  });
});
