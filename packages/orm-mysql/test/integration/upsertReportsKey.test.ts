/**
 * The key an upsert of a model with an AUTO_INCREMENT key reports on MySQL, against a live server, in a database of its
 * own. Connection settings come from ORM_TEST_MYSQL_* (see README). The database is
 * `<ORM_TEST_MYSQL_DATABASE_PREFIX><random>`, `orm_upsert_key_` by default, and dropped afterwards.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, InsertBehaviour, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import type { IUpdateResult, OrmDriver, SingleRelation } from '@spinajs/orm';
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
const DATABASE = `${process.env.ORM_TEST_MYSQL_DATABASE_PREFIX ?? 'orm_upsert_key_'}${randomUUID().slice(0, 8)}`;

@Connection('upsert-key')
@Model('uk_owner')
class UkOwner extends ModelBase<UkOwner> {
  @Primary()
  public Id: number;
}

@Connection('upsert-key')
@Model('uk_item')
class UkItem extends ModelBase<UkItem> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string | null;

  public owner_id: number | null;

  @BelongsTo(UkOwner, 'owner_id')
  public Owner: SingleRelation<UkOwner>;
}

class UpsertKeyConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.Config.logger = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
    this.Config.db = {
      ...(this.Config.db as object),
      Migration: { Startup: false },
      StrictTableCheck: false,
      DefaultConnection: 'upsert-key',
      Connections: [{ Driver: 'orm-driver-mysql', Name: 'upsert-key', ...SERVER, Database: DATABASE }],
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

const driver = (): OrmDriver => DI.get(Orm)!.Connections.get('upsert-key')!;
const sql = async (statement: string): Promise<void> => {
  await driver().schema().raw(statement);
};
const rows = () => driver().select<Array<{ Id: number; Email: string; Name: string | null; owner_id: number | null }>>().from('uk_item').orderBy('Id');

// The stored row differs from the column defaults (owner_id DEFAULT 7), so a conflict that wrote a default is seen. The
// upserts that expect owner_id kept leave it out: a null the caller sets is written.
describe('mysql upsert of a model with an AUTO_INCREMENT key reports the key (integration)', function () {
  this.timeout(60000);

  let admin: MySqlOrmDriver | undefined;

  before(async function () {
    if (!(await reachable())) {
      console.warn(`      MySQL at ${SERVER.Host}:${SERVER.Port} is unreachable, suite skipped`);
      this.skip();
    }

    admin = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'upsert-key-admin', Driver: 'orm-driver-mysql', ...SERVER, Database: 'mysql' }]);
    await admin.connect();
    await admin.schema().createDatabase(DATABASE);

    DI.clearCache();
    DI.register(UpsertKeyConf).as(Configuration);
    DI.register(MySqlOrmDriver).as('orm-driver-mysql');
    await DI.resolve(Orm);
    await sql('CREATE TABLE uk_owner (Id INT PRIMARY KEY)');
    await sql('CREATE TABLE uk_item (Id INT AUTO_INCREMENT PRIMARY KEY, Email VARCHAR(64) NOT NULL UNIQUE, Name VARCHAR(64) NULL, owner_id INT NULL DEFAULT 7)');
    await sql('INSERT INTO uk_owner VALUES (1), (2), (3), (7)');
    await DI.get(Orm)!.reloadTableInfo();
  });

  beforeEach(async () => {
    await sql('TRUNCATE TABLE uk_item');
    await sql("INSERT INTO uk_item (Id, Email, Name, owner_id) VALUES (5, 'e', 'x', 3)");
  });

  after(async () => {
    if (!admin) return;
    await DI.get(Orm)?.Connections.get('upsert-key')?.disconnect();
    DI.clearCache();
    await admin.executeOnDb(`DROP DATABASE IF EXISTS \`${DATABASE}\``, [], QueryContext.Schema);
    await admin.disconnect();
  });

  it('a conflict that changes no value still reports the key, so a later update() writes that row', async () => {
    const item = new UkItem({ Email: 'e', Name: 'x' });

    const result = await item.insert(InsertBehaviour.InsertOrUpdate);

    expect(item.Id).to.eq(5);
    expect(result.RowsAffected).to.eq(1);

    item.owner_id = 2;
    const updated: IUpdateResult = await item.update();

    expect(updated.RowsAffected).to.eq(1);
    expect(await rows()).to.deep.eq([{ Id: 5, Email: 'e', Name: 'x', owner_id: 2 }]);
  });

  it('a conflict that changes a value reports the key as before', async () => {
    const item = new UkItem({ Email: 'e', Name: 'y' });

    const result = await item.insert(InsertBehaviour.InsertOrUpdate);

    expect(item.Id).to.eq(5);
    expect(result.RowsAffected).to.eq(2);
    expect(await rows()).to.deep.eq([{ Id: 5, Email: 'e', Name: 'y', owner_id: 3 }]);
  });

  it('a new row reports its own generated key', async () => {
    const item = new UkItem({ Email: 'n', Name: 'z', owner_id: null });

    const result = await item.insert(InsertBehaviour.InsertOrUpdate);

    expect(result.RowsAffected).to.eq(1);
    expect(item.Id).to.eq((await rows()).find((r) => r.Email === 'n')!.Id);
  });

  it('on the same connection, a later insert without a generated key reports no key of the upsert', async () => {
    await driver().transaction(async () => {
      await new UkItem({ Email: 'e', Name: 'x' }).insert(InsertBehaviour.InsertOrUpdate);
      const later = await driver().insert().into('uk_owner').values({ Id: 9 });

      expect(later.LastInsertId).to.eq(0);
    });
  });
});
