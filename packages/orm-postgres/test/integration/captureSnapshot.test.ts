/**
 * The write capture's after-read against a live PostgreSQL: a control for the MySQL snapshot test of orm-mysql. Under
 * READ COMMITTED each statement sees what was committed before it, so the capture's after-read never hid a later commit;
 * inside a transaction the after-read now carries the row lock as on MySQL.
 *
 * Connection settings come from ORM_TEST_POSTGRES_* (see README). Run this file by name.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary, QueryContext, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, WriteStatement } from '@spinajs/orm';
import '@spinajs/log';
import { expect } from 'chai';
import 'mocha';
import pg from 'pg';
import { randomUUID } from 'node:crypto';

import { PostgresOrmDriver } from '../../src/index.js';

const SERVER = {
  Host: process.env.ORM_TEST_POSTGRES_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_POSTGRES_PORT ?? 15432),
  User: process.env.ORM_TEST_POSTGRES_USER ?? 'postgres',
  Password: process.env.ORM_TEST_POSTGRES_PASSWORD ?? 'postgres',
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
    this.Config.db = { ...(this.Config.db as object), Migration: { Startup: false }, StrictTableCheck: false, DefaultConnection: 'snapshot', Connections: [{ Driver: 'orm-driver-postgres', Name: 'snapshot', ...SERVER, Database: DATABASE }] };
  }
}

const maintenance = async (statement: string): Promise<void> => {
  const client = new pg.Client({ host: SERVER.Host, port: SERVER.Port, user: SERVER.User, password: SERVER.Password, database: 'postgres', connectionTimeoutMillis: 3000 });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
};

const driver = () => DI.get(Orm)!.Connections.get('snapshot')!;
const sql = async (statement: string): Promise<void> => {
  await driver().schema().raw(statement);
};
const otherNames = async (): Promise<string[]> => ((await driver().select().from('snap_other').orderBy('Id')) as { Name: string }[]).map((r) => r.Name);

describe('write capture after-read on postgres (integration)', function () {
  this.timeout(60000);

  let other: pg.Client;
  let sent: string[] = [];
  let created = false;

  before(async () => {
    await maintenance(`CREATE DATABASE "${DATABASE}"`);
    created = true;

    DI.clearCache();
    DI.register(SnapshotConf).as(Configuration);
    DI.register(PostgresOrmDriver).as('orm-driver-postgres');
    DI.register(Recorder).as(WriteObserver);
    await DI.resolve(Orm);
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
    other = new pg.Client({ host: SERVER.Host, port: SERVER.Port, user: SERVER.User, password: SERVER.Password, database: DATABASE, connectionTimeoutMillis: 3000 });
    await other.connect();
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
      if (created) await maintenance(`DROP DATABASE IF EXISTS "${DATABASE}"`);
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
});
