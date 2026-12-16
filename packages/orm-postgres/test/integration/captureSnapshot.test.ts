/**
 * The write capture's after-read against a live PostgreSQL: a control for the MySQL snapshot test of orm-mysql. Under
 * READ COMMITTED each statement sees what was committed before it, so the capture's after-read never hid a later commit;
 * inside a transaction the after-read now carries the row lock as on MySQL.
 *
 * Connection settings come from ORM_TEST_POSTGRES_* (see README). Run this file by name.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary, QueryContext, WriteCaptureRequired, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, WriteStatement } from '@spinajs/orm';
import '@spinajs/log';
import { expect } from 'chai';
import 'mocha';
import pg from 'pg';
import { randomUUID } from 'node:crypto';

import { PostgresOrmDriver } from '../../src/index.js';
import { adminQuery, PG_SERVER, requirePostgres } from './support.js';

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
    this.Config.db = { ...(this.Config.db as object), Migration: { Startup: false }, StrictTableCheck: false, DefaultConnection: 'snapshot', Connections: [{ Driver: 'orm-driver-postgres', Name: 'snapshot', ...PG_SERVER, Database: DATABASE }] };
  }
}

const driver = () => DI.get(Orm)!.Connections.get('snapshot')!;
const sql = async (statement: string): Promise<void> => {
  await driver().schema().raw(statement);
};
const otherNames = async (): Promise<string[]> => ((await driver().select().from('snap_other').orderBy('Id')) as { Name: string }[]).map((r) => r.Name);

describe('write capture after-read on postgres (integration)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  let other: pg.Client;
  let sent: string[] = [];
  let created = false;

  before(async function () {
    await requirePostgres(this);
    await adminQuery(`CREATE DATABASE "${DATABASE}"`);
    created = true;

    DI.clearCache();
    DI.register(SnapshotConf).as(Configuration);
    DI.register(PostgresOrmDriver).as('orm-driver-postgres');
    DI.register(Recorder).as(WriteObserver);
    orm = await DI.resolve(Orm);
    await sql('CREATE TABLE snap_item ("Id" INT PRIMARY KEY, "Name" VARCHAR(64))');
    await sql('CREATE TABLE snap_other ("Id" INT PRIMARY KEY, "Name" VARCHAR(64))');
    await DI.get(Orm)!.reloadTableInfo();

    const d = driver();
    if (!(d instanceof PostgresOrmDriver)) throw new Error('the snapshot connection is no PostgresOrmDriver');
    const execute = d.executeOnDb.bind(d);
    d.executeOnDb = (statement: string, params: unknown[], context: QueryContext) => {
      sent.push(statement);
      return execute(statement, params, context);
    };
  });

  beforeEach(async () => {
    await sql('TRUNCATE TABLE snap_item, snap_other');
    await sql(`INSERT INTO snap_item ("Id", "Name") VALUES (1, 'one'), (2, 'two')`);
    await sql(`INSERT INTO snap_other ("Id", "Name") VALUES (1, 'old')`);
    writes.length = 0;
    sent = [];
    other = new pg.Client({ host: PG_SERVER.Host, port: PG_SERVER.Port, user: PG_SERVER.User, password: PG_SERVER.Password, database: DATABASE, connectionTimeoutMillis: 3000 });
    await other.connect();
  });

  afterEach(async () => {
    await other?.end();
  });

  after(async () => {
    try {
      await orm?.dispose();
    } finally {
      DI.unregister(Recorder);
      // DI resolves the last registration of a token, and the harness's configuration was registered before this one.
      DI.unregister(SnapshotConf);
      DI.clearCache();
      if (created) await adminQuery(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    }
  });

  it("sees a commit after an update's capture, as READ COMMITTED always did", async () => {
    let seen: string[] = [];
    await driver().transaction(async () => {
      await SnapItem.update({ Name: 'mine' }).where('Id', 1);
      await other.query(`INSERT INTO snap_other ("Id", "Name") VALUES (2, 'theirs')`);
      seen = await otherNames();
    });

    expect(seen).to.deep.eq(['old', 'theirs']);
    expect(writes[0].rows).to.deep.eq([{ id: '1', before: { Id: 1, Name: 'one' }, after: { Id: 1, Name: 'mine' } }]);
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

    expect(outside, 'outside a transaction').to.deep.eq(['SELECT "Id" FROM "snap_item" WHERE "Id" = ?', 'SELECT * FROM "snap_item" WHERE "Id" IN (?)', 'SELECT * FROM "snap_item" WHERE "Id" IN (?)']);
    expect(inside, 'inside a transaction').to.deep.eq(['SELECT "Id" FROM "snap_item" WHERE "Id" = ? FOR UPDATE', 'SELECT * FROM "snap_item" WHERE "Id" IN (?) FOR UPDATE', 'SELECT * FROM "snap_item" WHERE "Id" IN (?) FOR UPDATE']);
  });

  it('refuses a model builder pointed at its table name in another case, which PostgreSQL takes for another table', async () => {
    await sql('CREATE TABLE "SNAP_ITEM" ("Id" INT PRIMARY KEY, "Name" VARCHAR(64))');
    await sql(`INSERT INTO "SNAP_ITEM" ("Id", "Name") VALUES (7, 'one')`);
    const config = await DI.resolve(Configuration);
    config.set('db.WriteCapture.Required', ['snap_item']);
    sent = [];
    let refused: unknown;
    try {
      refused = await SnapItem.update({ Name: 'mine' }).in('SNAP_ITEM').where('Name', 'one').then(() => undefined, (err: unknown) => err);
    } finally {
      config.set('db.WriteCapture.Required', []);
    }
    const sentByUpdate = [...sent];
    const upper = ((await driver().select().from('SNAP_ITEM')) as { Name: string }[]).map((r) => r.Name);
    await sql('DROP TABLE "SNAP_ITEM"');

    expect(refused).to.be.instanceOf(WriteCaptureRequired);
    expect(sentByUpdate).to.deep.eq([]);
    expect(writes).to.deep.eq([]);
    expect(upper).to.deep.eq(['one']);
  });
});
