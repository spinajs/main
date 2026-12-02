/**
 * The key an upsert of a model with an AUTO_INCREMENT key reports on a MySQL connection that turns mysql2's default
 * FOUND_ROWS client flag off, against a live server, in a database of its own. Connection settings come from
 * ORM_TEST_MYSQL_* (see README). The database is `<ORM_TEST_MYSQL_DATABASE_PREFIX><random>`, `orm_upsert_key_nofr_` by
 * default, and dropped afterwards.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, InsertBehaviour, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import type { IUpdateResult, OrmDriver } from '@spinajs/orm';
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
const DATABASE = `${process.env.ORM_TEST_MYSQL_DATABASE_PREFIX ?? 'orm_upsert_key_nofr_'}${randomUUID().slice(0, 8)}`;

@Connection('upsert-key-nofr')
@Model('nf_item')
class NfItem extends ModelBase<NfItem> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string | null;
}

class NoFoundRowsConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.Config.logger = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
    this.Config.db = {
      ...(this.Config.db as object),
      Migration: { Startup: false },
      StrictTableCheck: false,
      DefaultConnection: 'upsert-key-nofr',
      Connections: [{ Driver: 'orm-driver-mysql', Name: 'upsert-key-nofr', ...SERVER, Database: DATABASE, Options: { flags: '-FOUND_ROWS' } }],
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

const driver = (): OrmDriver => DI.get(Orm)!.Connections.get('upsert-key-nofr')!;
const sql = async (statement: string): Promise<void> => {
  await driver().schema().raw(statement);
};
const mysqlDriver = (): MySqlOrmDriver => {
  const connection = driver();
  if (!(connection instanceof MySqlOrmDriver)) throw new Error('upsert-key-nofr is not a MySQL connection');
  return connection;
};
const upsert = (clause: string): Promise<unknown> => mysqlDriver().executeOnDb(`INSERT INTO nf_item (Email, Name) VALUES ('e', 'x') ON DUPLICATE KEY UPDATE ${clause}`, [], QueryContext.Upsert);
const rows = () => driver().select<Array<{ Id: number; Email: string; Name: string | null }>>().from('nf_item').orderBy('Id');

describe('mysql upsert of a model with an AUTO_INCREMENT key reports the key without FOUND_ROWS (integration)', function () {
  this.timeout(60000);

  let admin: MySqlOrmDriver | undefined;

  before(async function () {
    if (!(await reachable())) {
      console.warn(`      MySQL at ${SERVER.Host}:${SERVER.Port} is unreachable, suite skipped`);
      this.skip();
    }

    admin = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'upsert-key-nofr-admin', Driver: 'orm-driver-mysql', ...SERVER, Database: 'mysql' }]);
    await admin.connect();
    await admin.schema().createDatabase(DATABASE);

    DI.clearCache();
    DI.register(NoFoundRowsConf).as(Configuration);
    DI.register(MySqlOrmDriver).as('orm-driver-mysql');
    await DI.resolve(Orm);
    await sql('CREATE TABLE nf_item (Id INT AUTO_INCREMENT PRIMARY KEY, Email VARCHAR(64) NOT NULL UNIQUE, Name VARCHAR(64) NULL)');
    await DI.get(Orm)!.reloadTableInfo();
  });

  beforeEach(async () => {
    await sql('TRUNCATE TABLE nf_item');
    await sql("INSERT INTO nf_item (Id, Email, Name) VALUES (5, 'e', 'x')");
  });

  after(async () => {
    if (!admin) return;
    await DI.get(Orm)?.Connections.get('upsert-key-nofr')?.disconnect();
    DI.clearCache();
    await admin.executeOnDb(`DROP DATABASE IF EXISTS \`${DATABASE}\``, [], QueryContext.Schema);
    await admin.disconnect();
  });

  it('the connection counts changed rows: an UPDATE that writes the stored value reports 0', async () => {
    const result = await driver().update().in('nf_item').update({ Name: 'x' }).where('Id', 5);

    expect(result.RowsAffected).to.eq(0);
  });

  it('the server reports the key of an unchanged row through LAST_INSERT_ID(Id), with 0 affected rows', async () => {
    expect(await upsert('Id = LAST_INSERT_ID(Id), Name = VALUES(Name)')).to.deep.include({ RowsAffected: 0, LastInsertId: 5 });
  });

  it('without LAST_INSERT_ID(Id) the server reports no key for an unchanged row', async () => {
    expect(await upsert('Name = VALUES(Name)')).to.deep.include({ RowsAffected: 0, LastInsertId: 0 });
  });

  it('a conflict that changes no value reports the key, so a later update() writes that row', async () => {
    const item = new NfItem({ Email: 'e', Name: 'x' });

    const result = await item.insert(InsertBehaviour.InsertOrUpdate);

    expect(result.RowsAffected).to.eq(0);
    expect(item.Id).to.eq(5);

    item.Name = 'y';
    const updated: IUpdateResult = await item.update();

    expect(updated.RowsAffected).to.eq(1);
    expect(await rows()).to.deep.eq([{ Id: 5, Email: 'e', Name: 'y' }]);
  });

  it('a conflict that changes a value reports the key as before', async () => {
    const item = new NfItem({ Email: 'e', Name: 'y' });

    const result = await item.insert(InsertBehaviour.InsertOrUpdate);

    expect(result.RowsAffected).to.eq(2);
    expect(item.Id).to.eq(5);
  });

  it('a new row reports its own generated key', async () => {
    const item = new NfItem({ Email: 'n', Name: 'z' });

    const result = await item.insert(InsertBehaviour.InsertOrUpdate);

    expect(result.RowsAffected).to.eq(1);
    expect(item.Id).to.eq((await rows()).find((r) => r.Email === 'n')!.Id);
  });
});
