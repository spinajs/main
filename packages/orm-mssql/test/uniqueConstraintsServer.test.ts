/**
 * Unique constraints read by tableInfo() and the upsert target they give, against a live SQL Server, in a database of
 * their own. Without a server the suite prints one line and is skipped; ORM_TEST_REQUIRE_MSSQL=1 makes a missing server
 * fail it.
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Connection, InsertBehaviour, Model, ModelBase, Orm, Primary } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import mssql from 'mssql';
import 'mocha';
import { MsSqlOrmDriver } from '../src/index.js';

const DATABASE = 'spinajs_mssql_unique_constraints';
const CONNECTION = 'mssql-unique-constraints-server';
const SERVER = { Host: 'localhost', User: 'sa', Password: 'yourStrong(!)Password', Options: { TrustServerCertificate: true, Schema: 'dbo' } };
const DROP_DATABASE = `IF DB_ID(N'${DATABASE}') IS NOT NULL BEGIN ALTER DATABASE [${DATABASE}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DATABASE}]; END`;

class UniqueConstraintsConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-mssql', Name: CONNECTION, Database: DATABASE, ...SERVER }] },
      },
      (target: unknown, source: unknown) => (Array.isArray(target) ? target.concat(source) : undefined),
    );
  }
}

@Connection(CONNECTION)
@Model('uq_item')
class UqItem extends ModelBase<UqItem> {
  @Primary()
  public Id: number;
  public TenantId: number | null;
  public Code: string;
  public Name: string;
}

@Connection(CONNECTION)
@Model('uq_member')
class UqMember extends ModelBase<UqMember> {
  @Primary()
  public Id: number;
  public TenantId: number;
  public Name: string;
}

@Connection(CONNECTION)
@Model('uq_account')
class UqAccount extends ModelBase<UqAccount> {
  @Primary()
  public Id: number;
  public Email: string;
  public Name: string;
}

const run = async (database: string, statement: string) => {
  const pool = await new mssql.ConnectionPool({ server: SERVER.Host, user: SERVER.User, password: SERVER.Password, database, options: { trustServerCertificate: true } }).connect();
  try {
    await pool.request().query(statement);
  } finally {
    await pool.close();
  }
};

describe('mssql unique constraints (live server)', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  let created = false;

  const connection = () => {
    const driver = orm?.Connections.get(CONNECTION);
    if (!driver) throw new Error(`no connection ${CONNECTION}`);
    return driver;
  };

  before(async function () {
    try {
      await run('master', `${DROP_DATABASE}; CREATE DATABASE [${DATABASE}]`);
      created = true;
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MSSQL === '1') {
        throw err;
      }

      console.warn(`      MSSQL at localhost is unreachable, suite skipped (set ORM_TEST_REQUIRE_MSSQL=1 to fail instead): ${(err as Error).message}`);
      this.skip();
    }

    // before the ORM connects: it reads the tables' columns once
    await run(
      DATABASE,
      `CREATE TABLE [uq_item] ([Id] INT PRIMARY KEY, [TenantId] INT NULL, [Code] NVARCHAR(16) NOT NULL, [Name] NVARCHAR(32) NOT NULL, CONSTRAINT [uq_item_tenant_code] UNIQUE ([TenantId], [Code]));
       CREATE TABLE [uq_member] ([Id] INT PRIMARY KEY, [TenantId] INT NOT NULL, [Name] NVARCHAR(32) NOT NULL, CONSTRAINT [uq_member_tenant_id] UNIQUE ([TenantId], [Id]));
       CREATE TABLE [uq_account] ([Id] INT PRIMARY KEY, [Email] NVARCHAR(64) NOT NULL, [Name] NVARCHAR(32) NOT NULL);
       CREATE UNIQUE INDEX [ix_account_email] ON [uq_account] ([Email]) INCLUDE ([Name]);
       CREATE TABLE [uq_reflect] ([Id] INT PRIMARY KEY, [A] INT NOT NULL, [B] INT NOT NULL, [C] INT NOT NULL, [D] INT NOT NULL, [E] INT NULL, [F] INT NOT NULL, [G] INT NOT NULL, CONSTRAINT [uq_reflect_ab] UNIQUE ([A], [B]), CONSTRAINT [uq_reflect_g] UNIQUE ([G]));
       CREATE UNIQUE INDEX [ix_reflect_c] ON [uq_reflect] ([C]) INCLUDE ([D]);
       CREATE UNIQUE INDEX [ix_reflect_ba] ON [uq_reflect] ([B], [A]);
       CREATE INDEX [ix_reflect_a] ON [uq_reflect] ([A]);
       CREATE UNIQUE INDEX [ix_reflect_e] ON [uq_reflect] ([E]) WHERE [E] IS NOT NULL;
       CREATE UNIQUE INDEX [ix_reflect_f] ON [uq_reflect] ([F]);
       ALTER INDEX [ix_reflect_f] ON [uq_reflect] DISABLE;
       ALTER INDEX [uq_reflect_g] ON [uq_reflect] DISABLE;`,
    );
    DI.clearCache();
    DI.register(UniqueConstraintsConf).as(Configuration);
    DI.register(MsSqlOrmDriver).as('orm-driver-mssql');
    orm = await DI.resolve(Orm);
  });

  beforeEach(async () => {
    await run(
      DATABASE,
      `DELETE FROM [uq_item]; INSERT INTO [uq_item] ([Id], [TenantId], [Code], [Name]) VALUES (1, 1, 'a', 'one');
       DELETE FROM [uq_member]; INSERT INTO [uq_member] ([Id], [TenantId], [Name]) VALUES (1, 1, 'one');
       DELETE FROM [uq_account]; INSERT INTO [uq_account] ([Id], [Email], [Name]) VALUES (1, 'm@x.io', 'M');`,
    );
  });

  after(async () => {
    await orm?.dispose();
    if (created) await run('master', DROP_DATABASE);
    DI.unregister(UniqueConstraintsConf);
    DI.clearCache();
  });

  it('names the unique indexes that hold each column, by key columns only', async () => {
    const columns = await connection().schema().tableInfo('uq_reflect');
    const constraints = Object.fromEntries(columns.map((c) => [c.Name, c.UniqueConstraints ? [...c.UniqueConstraints].sort() : c.UniqueConstraints]));

    // E: a filtered index; F and G: disabled; D: an INCLUDE column; Id: the key only
    expect(constraints).to.deep.eq({ Id: undefined, A: ['ix_reflect_ba', 'uq_reflect_ab'], B: ['ix_reflect_ba', 'uq_reflect_ab'], C: ['ix_reflect_c'], D: undefined, E: undefined, F: undefined, G: [] });
  });

  it('does not merge a row into another one that shares only one column of a composite UNIQUE', async () => {
    await UqItem.insert({ Id: 2, Code: 'a', Name: 'two' }, InsertBehaviour.InsertOrUpdate);

    const rows = (await UqItem.query().orderBy('Id')).map((r) => [r.Id, r.TenantId, r.Code, r.Name]);
    expect(rows).to.deep.eq([
      [1, 1, 'a', 'one'],
      [2, null, 'a', 'two'],
    ]);
  });

  it('merges on the composite UNIQUE the row carries in full', async () => {
    await UqItem.insert({ Id: 9, TenantId: 1, Code: 'a', Name: 'uno' }, InsertBehaviour.InsertOrUpdate);

    const rows = (await UqItem.query().orderBy('Id')).map((r) => [r.Id, r.TenantId, r.Code, r.Name]);
    expect(rows).to.deep.eq([[1, 1, 'a', 'uno']]);
  });

  it('merges on the key, not on the other column, of a UNIQUE that holds the whole key', async () => {
    await UqMember.insert({ Id: 2, TenantId: 1, Name: 'two' }, InsertBehaviour.InsertOrUpdate);

    const rows = (await UqMember.query().orderBy('Id')).map((r) => [r.Id, r.TenantId, r.Name]);
    expect(rows).to.deep.eq([
      [1, 1, 'one'],
      [2, 1, 'two'],
    ]);
  });

  it('merges on a column of a CREATE UNIQUE INDEX', async () => {
    await UqAccount.insert({ Id: 2, Email: 'm@x.io', Name: 'M2' }, InsertBehaviour.InsertOrUpdate);

    const rows = (await UqAccount.query().orderBy('Id')).map((r) => [r.Id, r.Email, r.Name]);
    expect(rows).to.deep.eq([[1, 'm@x.io', 'M2']]);
  });
});
