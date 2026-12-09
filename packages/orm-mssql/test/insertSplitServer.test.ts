/**
 * A multi-row insert split into several statements, and savepoints started together, against a live SQL Server.
 * The suite skips when the server does not answer; with ORM_TEST_REQUIRE_MSSQL=1 it fails instead.
 *
 *   docker compose --profile test up -d mssql mssql-init
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Orm, UniqueViolation } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import mssql from 'mssql';
import 'mocha';
import net from 'node:net';
import { randomUUID } from 'node:crypto';

import { MsSqlOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const SERVER = { Host: 'localhost', Port: 1433, User: 'sa', Password: 'yourStrong(!)Password' };
const DATABASE = `tq_02_split_${randomUUID().slice(0, 8)}`;

class SplitServerConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.Config.logger = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
    this.Config.db = {
      ...(this.Config.db as object),
      Migration: { Startup: false },
      StrictTableCheck: false,
      DefaultConnection: 'mssql-split',
      Connections: [{ Driver: 'orm-driver-mssql', Name: 'mssql-split', Host: SERVER.Host, User: SERVER.User, Password: SERVER.Password, Database: DATABASE, Options: { TrustServerCertificate: true, Schema: 'dbo' } }],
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

async function asAdmin(statement: string): Promise<void> {
  const pool = await new mssql.ConnectionPool({ server: SERVER.Host, port: SERVER.Port, user: SERVER.User, password: SERVER.Password, database: 'master', options: { trustServerCertificate: true } }).connect();
  try {
    await pool.request().query(statement);
  } finally {
    await pool.close();
  }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const driver = (): OrmDriver => DI.get(Orm)!.Connections.get('mssql-split')!;
const range = (first: number, count: number) => Array.from({ length: count }, (_, i) => ({ Id: first + i, Name: `n${first + i - 1}` }));
const countBetween = async (low: number, high: number) => Number(await driver().select().from('tq_split').where('Id', '>=', low).where('Id', '<=', high).selectCount());

describe('mssql insert split by MaxInsertRows (server)', function () {
  this.timeout(120000);

  let booted = false;

  before(async function () {
    if (!(await reachable())) {
      if (process.env.ORM_TEST_REQUIRE_MSSQL === '1') throw new Error(`SQL Server at ${SERVER.Host}:${SERVER.Port} is unreachable and ORM_TEST_REQUIRE_MSSQL=1`);
      console.warn(`      SQL Server at ${SERVER.Host}:${SERVER.Port} is unreachable, suite skipped (set ORM_TEST_REQUIRE_MSSQL=1 to fail instead)`);
      this.skip();
    }

    await asAdmin(`CREATE DATABASE [${DATABASE}]`);
    DI.clearCache();
    DI.register(SplitServerConf).as(Configuration);
    DI.register(MsSqlOrmDriver).as('orm-driver-mssql');
    await DI.resolve(Orm);
    booted = true;
    await driver().schema().raw('CREATE TABLE [tq_split] ([Id] INT NOT NULL PRIMARY KEY, [Name] NVARCHAR(32) NULL)');
    await DI.get(Orm)!.reloadTableInfo();
  });

  beforeEach(async () => {
    await driver().schema().raw('DELETE FROM [tq_split]');
  });

  after(async () => {
    if (!booted) return;
    await DI.get(Orm)?.Connections.get('mssql-split')?.disconnect();
    DI.clearCache();
    await asAdmin(`ALTER DATABASE [${DATABASE}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DATABASE}]`);
  });

  it('rolls every statement back when the last one fails', async () => {
    const payload = range(1, 1500);
    payload[1499].Id = 1;

    await expect(driver().insert().into('tq_split').values(payload)).to.be.rejectedWith(UniqueViolation);
    expect(await countBetween(1, 1500)).to.eq(0);
  });

  it('commits no row of an insert whose last statement failed inside the caller transaction', async () => {
    const payload = range(1, 1500);
    payload[1499].Id = 1;

    await driver().transaction(async () => {
      await expect(driver().insert().into('tq_split').values(payload)).to.be.rejectedWith(UniqueViolation);
    });

    expect(await countBetween(1, 1500)).to.eq(0);
  });

  it('keeps the rows of one insert and none of the other when two run together inside the caller transaction', async () => {
    const kept = range(1, 1500);
    const failed = range(1501, 1500);
    failed[1499].Id = 100000;

    const outcomes = await driver().transaction(async () => {
      await driver().insert().into('tq_split').values({ Id: 100000, Name: 'caller' });
      return Promise.allSettled([driver().insert().into('tq_split').values(kept), driver().insert().into('tq_split').values(failed)]);
    });

    expect(outcomes.map((o) => o.status)).to.deep.equal(['fulfilled', 'rejected']);
    expect((outcomes[1] as PromiseRejectedResult).reason).to.be.instanceOf(UniqueViolation);
    expect(await countBetween(1, 1500)).to.eq(1500);
    expect(await countBetween(1501, 3000)).to.eq(0);
    expect(await countBetween(100000, 100000)).to.eq(1);
  });

  it('commits each of two savepoints started together with its own rows only', async () => {
    const outcomes = await driver().transaction(async () => {
      return Promise.allSettled([
        driver().transaction(async () => {
          await driver().insert().into('tq_split').values({ Id: 1, Name: 'a1' });
          await tick();
          await driver().insert().into('tq_split').values({ Id: 2, Name: 'a2' });
        }),
        driver().transaction(async () => {
          await driver().insert().into('tq_split').values({ Id: 3, Name: 'b1' });
          throw new Error('b fails');
        }),
      ]);
    });

    expect(outcomes.map((o) => o.status)).to.deep.equal(['fulfilled', 'rejected']);
    expect(await countBetween(1, 2)).to.eq(2);
    expect(await countBetween(3, 3)).to.eq(0);
  });
});
