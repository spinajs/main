/**
 * The migration table of a connection that sets Options.Schema, while the table sits in another schema, against a
 * live SQL Server ( docker compose --profile test up -d mssql ). Without a server the suite prints one line and is
 * skipped; ORM_TEST_REQUIRE_MSSQL=1 makes a missing server fail it.
 */
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { DefaultMigrationService, Migration, MigrationRunner, OrmMigration, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { randomUUID } from 'node:crypto';

import { MsSqlMigrationService, MsSqlOrmDriver } from '../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const SERVER = {
  Host: process.env.ORM_TEST_MSSQL_HOST ?? 'localhost',
  Port: Number(process.env.ORM_TEST_MSSQL_PORT ?? 1433),
  User: process.env.ORM_TEST_MSSQL_USER ?? 'sa',
  Password: process.env.ORM_TEST_MSSQL_PASSWORD ?? 'yourStrong(!)Password',
};

async function driverOn(name: string, database: string, schema?: string): Promise<MsSqlOrmDriver> {
  const driver = await DI.child().resolve(MsSqlOrmDriver, [{ Name: name, Driver: 'orm-driver-mssql', ...SERVER, Database: database, Options: { TrustServerCertificate: true, ...(schema ? { Schema: schema } : {}) } }]);
  await driver.connect();
  return driver;
}

describe('mssql migration table in another schema (live server)', function () {
  this.timeout(60000);

  const database = `v4_ox_76_${randomUUID().slice(0, 8)}`;
  const ran: string[] = [];
  let admin: MsSqlOrmDriver | undefined;
  let plain: MsSqlOrmDriver;
  let app: MsSqlOrmDriver;

  @Migration('ox76-app')
  class Ox76_App_2031_01_01_00_00_00 extends OrmMigration {
    public async up() {
      ran.push('app');
    }
    public async down() {}
  }

  @Migration('ox76-plain')
  class Ox76_Plain_2031_01_01_00_00_00 extends OrmMigration {
    public async up() {
      ran.push('plain');
    }
    public async down() {}
  }

  const runner = (name: string, driver: MsSqlOrmDriver, type: new () => OrmMigration) => new MigrationRunner({ Migrations: [{ file: `${type.name}.ts`, name: type.name, type }], Connections: new Map([[name, driver]]) });

  const schemasHolding = async (table: string) => {
    const rows: Array<{ s: string }> = await plain.executeOnDb('SELECT TABLE_SCHEMA AS s FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME=? ORDER BY TABLE_SCHEMA', [table], QueryContext.Select);
    return rows.map((r) => r.s);
  };

  const refusal = /Migration table spinajs_migration of connection ox76-app is in schema dbo, but Options\.Schema is app: move spinajs_migration and spinajs_migration_lock there first \( ALTER SCHEMA \[app\] TRANSFER \[dbo\]\.\[spinajs_migration\] \) or remove Options\.Schema/;

  before(async function () {
    try {
      admin = await driverOn('ox76-admin', 'master');
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MSSQL === '1') {
        throw err;
      }

      console.warn(`      MSSQL at localhost is unreachable, suite skipped (set ORM_TEST_REQUIRE_MSSQL=1 to fail instead): ${(err as Error).message}`);
      this.skip();
    }

    await admin.executeOnDb(`CREATE DATABASE [${database}]`, [], QueryContext.Schema);
    plain = await driverOn('ox76-plain', database);
    await plain.executeOnDb('CREATE SCHEMA app', [], QueryContext.Schema);
    // the history an app wrote before it set Options.Schema
    await new DefaultMigrationService(plain).ensureStorage();
    app = await driverOn('ox76-app', database, 'app');
  });

  after(async () => {
    DI.unregister(Ox76_App_2031_01_01_00_00_00);
    DI.unregister(Ox76_Plain_2031_01_01_00_00_00);
    await app?.disconnect();
    await plain?.disconnect();
    if (admin) {
      await admin.executeOnDb(`IF DB_ID(N'${database}') IS NOT NULL BEGIN ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}] END`, [], QueryContext.Schema);
      const left: unknown[] = await admin.executeOnDb('SELECT name FROM sys.databases WHERE name = ?', [database], QueryContext.Select);
      await admin.disconnect();
      expect(left, `database ${database} was dropped`).to.have.length(0);
    }
  });

  it('is the migration service the driver registers', () => {
    expect(app.Container.resolve(DefaultMigrationService, [app])).to.be.instanceOf(MsSqlMigrationService);
  });

  it('refuses to migrate when the table is in another schema, and creates no second history', async () => {
    ran.length = 0;

    await expect(runner('ox76-app', app, Ox76_App_2031_01_01_00_00_00).up()).to.be.rejectedWith(refusal);

    expect(ran).to.eql([]);
    expect(await schemasHolding('spinajs_migration')).to.eql(['dbo']);
    expect(await schemasHolding('spinajs_migration_lock')).to.eql(['dbo']);
  });

  it('refuses a read-only status when the table is in another schema, instead of reporting every migration pending', async () => {
    await expect(runner('ox76-app', app, Ox76_App_2031_01_01_00_00_00).status({ readOnly: true })).to.be.rejectedWith(refusal);
  });

  it('migrates as before on a connection without a schema over the same database', async () => {
    ran.length = 0;

    await runner('ox76-plain', plain, Ox76_Plain_2031_01_01_00_00_00).up();

    expect(ran).to.eql(['plain']);
    const status = await runner('ox76-plain', plain, Ox76_Plain_2031_01_01_00_00_00).status({ readOnly: true });
    expect(status.map((s) => s.applied)).to.eql([true]);
  });

  it('migrates once the table is moved into the connection schema', async () => {
    await plain.executeOnDb('ALTER SCHEMA app TRANSFER dbo.spinajs_migration; ALTER SCHEMA app TRANSFER dbo.spinajs_migration_lock', [], QueryContext.Schema);
    ran.length = 0;

    await runner('ox76-app', app, Ox76_App_2031_01_01_00_00_00).up();

    expect(ran).to.eql(['app']);
    expect(await schemasHolding('spinajs_migration')).to.eql(['app']);
  });

  it('passes when the table is in the connection schema and in another schema too', async () => {
    await plain.executeOnDb('CREATE TABLE dbo.spinajs_migration (Id INT)', [], QueryContext.Schema);
    expect(await schemasHolding('spinajs_migration')).to.eql(['app', 'dbo']);

    const status = await runner('ox76-app', app, Ox76_App_2031_01_01_00_00_00).status({ readOnly: true });
    expect(status.map((s) => s.applied)).to.eql([true]);
    await expect(runner('ox76-app', app, Ox76_App_2031_01_01_00_00_00).up()).to.be.fulfilled;
  });
});
