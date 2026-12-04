/**
 * The write capture's after-read against a live MySQL under REPEATABLE READ: inside a transaction it is a locking read
 * of the rows the statement wrote, so it opens no consistent snapshot before the statement's observers run.
 *
 * Connection settings come from ORM_TEST_MYSQL_* (see README). Run this file by name.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary, QueryContext, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, WriteStatement } from '@spinajs/orm';
import '@spinajs/log';
import { expect } from 'chai';
import 'mocha';
import mysql from 'mysql2/promise';
import { randomUUID } from 'node:crypto';

import { MySqlOrmDriver } from '../../src/index.js';

const SERVER = {
  Host: process.env.ORM_TEST_MYSQL_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306),
  User: process.env.ORM_TEST_MYSQL_USER ?? 'root',
  Password: process.env.ORM_TEST_MYSQL_PASSWORD ?? 'root',
};
const DATABASE = `v4_ox_72_${randomUUID().slice(0, 8)}`;

@Connection('snapshot')
@Model('snap_item')
class SnapItem extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

const writes: CapturedWrite[] = [];
// A transactional interest makes the ORM open a transaction around a statement run outside one.
let transactional = true;

class Recorder extends WriteObserver {
  interest({ model }: WriteStatement): CaptureInterest | undefined {
    return model === SnapItem ? { columns: '*', transactional } : undefined;
  }

  async observe(write: CapturedWrite): Promise<void> {
    writes.push(write);
  }
}

class SnapshotConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.Config.logger = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
    this.Config.db = { ...(this.Config.db as object), Migration: { Startup: false }, StrictTableCheck: false, DefaultConnection: 'snapshot', Connections: [{ Driver: 'orm-driver-mysql', Name: 'snapshot', ...SERVER, Database: DATABASE }] };
  }
}

const driver = () => DI.get(Orm)!.Connections.get('snapshot')!;
const sql = async (statement: string): Promise<void> => {
  await driver().schema().raw(statement);
};
const otherNames = async (): Promise<string[]> => ((await driver().select().from('snap_other').orderBy('Id')) as { Name: string }[]).map((r) => r.Name);

describe('write capture after-read on mysql (integration)', function () {
  this.timeout(60000);

  let admin: MySqlOrmDriver;
  let other: mysql.Connection;
  let sent: string[] = [];

  before(async () => {
    admin = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'snapshot-admin', Driver: 'orm-driver-mysql', ...SERVER, Database: 'mysql' }]);
    await admin.connect();
    await admin.schema().createDatabase(DATABASE);

    DI.clearCache();
    DI.register(SnapshotConf).as(Configuration);
    DI.register(MySqlOrmDriver).as('orm-driver-mysql');
    DI.register(Recorder).as(WriteObserver);
    await DI.resolve(Orm);
    await sql('CREATE TABLE snap_item (Id INT PRIMARY KEY, Name VARCHAR(64))');
    await sql('CREATE TABLE snap_other (Id INT PRIMARY KEY, Name VARCHAR(64))');
    await sql('CREATE TABLE snap_gate (Id INT PRIMARY KEY)');
    await DI.get(Orm)!.reloadTableInfo();

    const d = driver();
    if (!(d instanceof MySqlOrmDriver)) throw new Error('the snapshot connection is no MySqlOrmDriver');
    const execute = d.executeOnDb.bind(d);
    d.executeOnDb = (statement: string, params: unknown[], context: QueryContext) => {
      sent.push(statement);
      return execute(statement, params, context);
    };
  });

  beforeEach(async () => {
    for (const table of ['snap_item', 'snap_other', 'snap_gate']) await sql(`TRUNCATE TABLE ${table}`);
    await sql("INSERT INTO snap_item (Id, Name) VALUES (1, 'one'), (2, 'two')");
    await sql("INSERT INTO snap_other (Id, Name) VALUES (1, 'old')");
    await sql('INSERT INTO snap_gate (Id) VALUES (1)');
    writes.length = 0;
    sent = [];
    other = await mysql.createConnection({ host: SERVER.Host, port: SERVER.Port, user: SERVER.User, password: SERVER.Password, database: DATABASE });
  });

  afterEach(async () => {
    await other?.end();
  });

  after(async () => {
    try {
      await DI.get(Orm)?.Connections.get('snapshot')?.disconnect();
      DI.unregister(Recorder);
      DI.clearCache();
    } finally {
      await admin.executeOnDb(`DROP DATABASE IF EXISTS \`${DATABASE}\``, [], QueryContext.Schema);
      await admin.disconnect();
    }
  });

  it("an update's capture opens no REPEATABLE READ snapshot", async () => {
    let seen: string[] = [];
    await driver().transaction(async () => {
      await SnapItem.update({ Name: 'mine' }).where('Id', 1);
      await other.query("INSERT INTO snap_other (Id, Name) VALUES (2, 'theirs')");
      seen = await otherNames();
    });

    expect(seen).to.deep.eq(['old', 'theirs']);
    expect(writes[0].rows).to.deep.eq([{ id: '1', before: { Id: 1, Name: 'one' }, after: { Id: 1, Name: 'mine' } }]);
  });

  it("an insert's capture opens no REPEATABLE READ snapshot", async () => {
    let seen: string[] = [];
    await driver().transaction(async () => {
      await SnapItem.insert({ Id: 3, Name: 'three' });
      await other.query("INSERT INTO snap_other (Id, Name) VALUES (2, 'theirs')");
      seen = await otherNames();
    });

    expect(seen).to.deep.eq(['old', 'theirs']);
    expect(writes[0].rows).to.deep.eq([{ id: '3', before: undefined, after: { Id: 3, Name: 'three' } }]);
  });

  it('sees what another writer committed while the transaction waited for its lock after the update', async () => {
    await other.query('START TRANSACTION');
    await other.query('SELECT Id FROM snap_gate WHERE Id = 1 FOR UPDATE');
    let seen: string[] = [];
    let updated!: () => void;
    const afterUpdate = new Promise<void>((resolve) => (updated = resolve));

    const mine = driver().transaction(async () => {
      await SnapItem.update({ Name: 'mine' }).where('Id', 1);
      updated();
      // waits for the other session's lock
      await driver().select().from('snap_gate').where('Id', 1).forUpdate();
      seen = await otherNames();
    });

    await afterUpdate;
    await other.query("INSERT INTO snap_other (Id, Name) VALUES (2, 'theirs')");
    await other.query('COMMIT');
    await mine;

    expect(seen).to.deep.eq(['old', 'theirs']);
  });

  it('locks the after-read inside a transaction and leaves it plain outside one', async () => {
    await driver().transaction(async () => {
      await SnapItem.update({ Name: 'mine' }).where('Id', 1);
    });
    const inside = sent.filter((s) => s.startsWith('SELECT'));
    sent = [];
    transactional = false;
    try {
      await SnapItem.update({ Name: 'again' }).where('Id', 2);
    } finally {
      transactional = true;
    }
    const outside = sent.filter((s) => s.startsWith('SELECT'));
    const table = `\`${DATABASE}\`.\`snap_item\``;

    expect(outside, 'outside a transaction').to.deep.eq([`SELECT \`Id\` FROM ${table} WHERE \`Id\` = ?`, `SELECT * FROM ${table} WHERE \`Id\` IN (?)`, `SELECT * FROM ${table} WHERE \`Id\` IN (?)`]);
    expect(inside, 'inside a transaction').to.deep.eq([`SELECT \`Id\` FROM ${table} WHERE \`Id\` = ? FOR UPDATE`, `SELECT * FROM ${table} WHERE \`Id\` IN (?) FOR UPDATE`, `SELECT * FROM ${table} WHERE \`Id\` IN (?) FOR UPDATE`]);
  });
});
