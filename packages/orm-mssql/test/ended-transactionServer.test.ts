/**
 * What SQL Server does with work issued after its transaction ended, against a live server (CI:
 * .github/workflows/orm-mssql.yml), in a database of its own per run. Skips, with a printed line, when the server does
 * not answer. The unit pin is `ended-transaction.test.ts`.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Orm, OrmException, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import _ from 'lodash';
import 'mocha';
import mssql from 'mssql';
import { randomBytes } from 'node:crypto';

import { MsSqlOrmDriver } from '../src/index.js';

const expect = chai.expect;

const SERVER = { server: 'localhost', port: 1433, user: 'sa', password: 'yourStrong(!)Password' };
const DATABASE = `v4_sx_03c_${randomBytes(4).toString('hex')}`;
const CONNECTION = 'mssql-ended-transaction';

class EndedTransactionConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: {
          StrictTableCheck: false,
          Connections: [{ Driver: 'orm-driver-mssql', Name: CONNECTION, Host: SERVER.server, User: SERVER.user, Password: SERVER.password, Database: DATABASE, Options: { TrustServerCertificate: true, Schema: 'dbo' } }],
        },
      },
      (target: unknown, source: unknown) => (Array.isArray(target) ? target.concat(source) : undefined),
    );
  }
}

describe('mssql work issued after its transaction ended (live server)', function () {
  this.timeout(60000);

  let admin: mssql.ConnectionPool | undefined;
  let orm: Orm | undefined;
  let driver: MsSqlOrmDriver;

  const names = async () => ((await driver.executeOnDb('SELECT [name] FROM [late_statement]', [], QueryContext.Select)) as { name: string }[]).map((r) => r.name);

  before(async function () {
    try {
      admin = await new mssql.ConnectionPool({ ...SERVER, database: 'master', options: { trustServerCertificate: true }, connectionTimeout: 3000 }).connect();
    } catch (err) {
      console.log(`      skipped: no SQL Server at ${SERVER.server}:${SERVER.port} (${err instanceof Error ? err.message : String(err)})`);
      this.skip();
    }
    await admin.request().query(`CREATE DATABASE [${DATABASE}]`);
    await admin.request().query(`CREATE TABLE [${DATABASE}].[dbo].[late_statement] ([name] NVARCHAR(32) NOT NULL)`);
    DI.clearCache();
    DI.register(EndedTransactionConf).as(Configuration);
    DI.register(MsSqlOrmDriver).as('orm-driver-mssql');
    orm = await DI.resolve(Orm);
    driver = orm.Connections.get(CONNECTION) as MsSqlOrmDriver;
  });

  beforeEach(async () => {
    await driver.executeOnDb('DELETE FROM [late_statement]', [], QueryContext.Delete);
  });

  after(async () => {
    await orm?.dispose();
    DI.unregister(EndedTransactionConf);
    DI.clearCache();
    try {
      await admin?.request().query(`DROP DATABASE IF EXISTS [${DATABASE}]`);
    } finally {
      await admin?.close();
    }
  });

  it("refuses a statement issued after its transaction ended, and the next request's transaction gets none of it", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<unknown> = Promise.resolve();
    await driver.transaction(async () => {
      // a statement the callback forgot to await: it starts after the commit
      late = gate.then(() => driver.executeOnDb("INSERT INTO [late_statement] ([name]) VALUES (N'late')", [], QueryContext.Insert));
    });
    const outcome = late.then(
      () => undefined,
      (err: unknown) => err,
    );

    // the late statement runs while another transaction holds a connection of the pool
    await driver.transaction(async () => {
      await driver.executeOnDb("INSERT INTO [late_statement] ([name]) VALUES (N'inside')", [], QueryContext.Insert);
      release();
      await outcome;
    });

    const refused = await outcome;
    expect(refused).to.be.instanceOf(OrmException);
    expect(refused).to.have.nested.property('inner.code', 'ENOTBEGUN');
    expect(await names()).to.deep.equal(['inside']);
  });

  it('refuses a late nested transaction instead of committing it on its own', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<unknown> = Promise.resolve();
    await driver.transaction(async () => {
      // a nested transaction the callback forgot to await: a transactional query or a split insert does the same
      late = gate.then(() => driver.transaction(() => driver.executeOnDb("INSERT INTO [late_statement] ([name]) VALUES (N'late-tx')", [], QueryContext.Insert)));
    });
    release();

    const refused = (await late.then(
      () => undefined,
      (err: unknown) => err,
    )) as { code?: unknown; inner?: { code?: unknown } } | undefined;
    expect(refused?.code ?? refused?.inner?.code).to.equal('ENOTBEGUN');
    expect(await names()).to.deep.equal([]);
  });
});
