/**
 * An upsert guarded by whenSame() against a live MySQL, in a database of its own (`tl02b9_<random>`, dropped
 * afterwards). Connection settings come from ORM_TEST_MYSQL_* (see README).
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm, QueryContext } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import '@spinajs/log';
import { expect } from 'chai';
import 'mocha';
import net from 'node:net';
import { randomUUID } from 'node:crypto';

import { MySqlOrmDriver } from '../../src/index.js';

const SERVER = {
  Host: process.env.ORM_TEST_MYSQL_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306),
  User: process.env.ORM_TEST_MYSQL_USER ?? 'root',
  Password: process.env.ORM_TEST_MYSQL_PASSWORD ?? 'root',
};
const DATABASE = `tl02b9_${randomUUID().slice(0, 8)}`;
const CONNECTION = 'upsert-guard';

class UpsertGuardConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.Config.logger = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
    this.Config.db = {
      ...(this.Config.db as object),
      Migration: { Startup: false },
      StrictTableCheck: false,
      DefaultConnection: CONNECTION,
      Connections: [{ Driver: 'orm-driver-mysql', Name: CONNECTION, ...SERVER, Database: DATABASE }],
    };
  }
}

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

const driver = (): OrmDriver => DI.get(Orm)!.Connections.get(CONNECTION)!;
const sql = async (statement: string): Promise<void> => {
  await driver().schema().raw(statement);
};
const lines = () => driver().select<Array<{ Id: number; sku: string; owner: string }>>().from('ug_line').orderBy('Id');
const upsert = (values: Array<{ Id: number; sku: string; owner: string }>) => driver().insert().into('ug_line').values(values).onDuplicate('Id').update(['sku', 'owner']).whenSame('owner');

describe('mysql upsert guarded by whenSame() (integration)', function () {
  this.timeout(60000);

  let admin: MySqlOrmDriver | undefined;

  before(async function () {
    if (!(await reachable())) {
      console.warn(`      MySQL at ${SERVER.Host}:${SERVER.Port} is unreachable, suite skipped`);
      this.skip();
    }

    admin = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'upsert-guard-admin', Driver: 'orm-driver-mysql', ...SERVER, Database: 'mysql' }]);
    await admin.connect();
    await admin.schema().createDatabase(DATABASE);

    DI.clearCache();
    DI.register(UpsertGuardConf).as(Configuration);
    DI.register(MySqlOrmDriver).as('orm-driver-mysql');
    await DI.resolve(Orm);
    await sql('CREATE TABLE ug_line (Id INT PRIMARY KEY, sku VARCHAR(32) NOT NULL, owner VARCHAR(32) NOT NULL)');
  });

  beforeEach(async () => {
    await sql('TRUNCATE TABLE ug_line');
    await sql("INSERT INTO ug_line VALUES (1, 'x', 'a'), (2, 'y', 'b')");
  });

  after(async () => {
    if (!admin) return;
    await DI.get(Orm)?.Connections.get(CONNECTION)?.disconnect();
    DI.clearCache();
    await admin.executeOnDb(`DROP DATABASE IF EXISTS \`${DATABASE}\``, [], QueryContext.Schema);
    await admin.disconnect();
  });

  it('leaves a row of another owner as it is and updates a row of the same owner', async () => {
    await upsert([{ Id: 2, sku: 'taken', owner: 'a' }]);
    await upsert([{ Id: 1, sku: 'mine', owner: 'a' }]);

    expect(await lines()).to.deep.eq([
      { Id: 1, sku: 'mine', owner: 'a' },
      { Id: 2, sku: 'y', owner: 'b' },
    ]);
  });

  it('judges each row of one statement on its own', async () => {
    await upsert([
      { Id: 1, sku: 'one', owner: 'b' },
      { Id: 2, sku: 'two', owner: 'b' },
    ]);

    expect(await lines()).to.deep.eq([
      { Id: 1, sku: 'x', owner: 'a' },
      { Id: 2, sku: 'two', owner: 'b' },
    ]);
  });
});
